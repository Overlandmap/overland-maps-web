#!/usr/bin/env python3
"""Build a country-aware route graph and write GPX 1.1 plus review tables.

Dependencies: scripts/requirements-route-segmentation.txt. See
scripts/README-route-segmentation.md for the topology and GPX extension format.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import csv
import hashlib
import json
import math
from pathlib import Path
import time
import xml.etree.ElementTree as ET
from network_geohash import geohash
from network_country_status import extract_country_statuses, load_country_statuses, overlanding_status

# Shapely 1.x also lacks the vectorized operations and STRtree query behavior
# used below, so substituting only make_valid would not make it compatible.
try:
    import shapely
except ImportError:
    raise SystemExit(
        "Route segmentation requires Shapely 2.x. Set up the virtual environment "
        "in scripts/README-route-segmentation.md and run the script with that "
        "environment's Python. Dependencies: scripts/requirements-route-segmentation.txt"
    ) from None


def check_shapely(module):
    version = str(getattr(module, "__version__", "unknown"))
    required = ("make_valid", "intersection", "points")
    if version.split(".")[0] != "2" or not all(callable(getattr(module, name, None)) for name in required):
        location = getattr(module, "__file__", "unknown location")
        raise RuntimeError(
            f"Route segmentation requires Shapely 2.x with its vectorized APIs. "
            f"Loaded version {version} from {location}. "
            "Set up the virtual environment in scripts/README-route-segmentation.md "
            "and run the script with that environment's Python. "
            "Dependencies: scripts/requirements-route-segmentation.txt"
        )


try:
    check_shapely(shapely)
except RuntimeError as error:
    raise SystemExit(str(error)) from None

import numpy as np
from pyproj import Geod
from shapely.geometry import LineString, Point, box, shape
from shapely.strtree import STRtree

GPX = "http://www.topografix.com/GPX/1/1"
OM = "https://overland-maps.org/xmlns/route-network/1"
GEOD = Geod(ellps="WGS84")
COUNTRY_MIN_FRACTION = 0.10
ZONE_MIN_FRACTION = 0.80
BORDER_OSCILLATION_LIMIT_M = 10000
SHORT_SEGMENT_LIMIT_M = 1000
# Intersection cuts closer than this (measured in metres along the edge) to an
# edge endpoint or to an already-placed cut are moved onto that existing break
# point, so crossings of near-duplicate tracks never carve off a sub-metre atom.
MIN_INTERSECTION_SEGMENT_M = 50
# Route endpoints within this distance of each other are unified into a single
# shared graph node (keeping each track's own coordinate), so tracks that start
# and end at the same real-world place meet at one node instead of leaving short
# stubs. Must stay well under the node tolerance so the merged node's anchor is
# within tolerance of every member endpoint.
ENDPOINT_CLUSTER_RADIUS_M = 50
# Segment IDs join the geohashes of the segment's start and end points at this
# precision (5 characters is a cell of about 4.9 km x 4.9 km).
SEGMENT_ID_GEOHASH_PRECISION = 5
COUNTRY_TRANSITION_POST_TOLERANCE_M = 3000
BORDER_POST_CROSSING_RADIUS_M = 10000
BORDER_POST_TRACK_DISTANCE_M = 1000
ET.register_namespace("", GPX)
ET.register_namespace("om", OM)


def coordinate(p):
    # Sub-micrometre normalization makes independently calculated intersections
    # share a key. This is unrelated to the configurable node-matching tolerance.
    return (round(float(p[0]), 12), round(float(p[1]), 12))


def edge_key(a, b):
    return (a, b) if a < b else (b, a)


def metres(a, b):
    return abs(GEOD.inv(*a, *b)[2])


def digest(prefix, value):
    return prefix + hashlib.sha256(json.dumps(value, separators=(",", ":")).encode()).hexdigest()[:20]


def significant_countries(evidence, segment_length_m):
    """Return countries covering at least 10% of the entire segment length."""
    if segment_length_m <= 0:
        return []
    minimum = COUNTRY_MIN_FRACTION * segment_length_m
    return sorted(code for code, length in evidence.items()
                  if code is not None and length >= minimum and length > 0)


def matched_zone(evidence, segment_length_m):
    """Return the zone covering at least 80% of the entire segment length."""
    if segment_length_m <= 0:
        return None
    minimum = ZONE_MIN_FRACTION * segment_length_m
    qualifying = [(length, zone_id) for zone_id, length in evidence.items()
                  if zone_id is not None and length + 1e-9 >= minimum and length > 0]
    if not qualifying:
        return None
    # Prefer highest coverage, then deterministic zone ID tie-break.
    return min(qualifying, key=lambda item: (-item[0], item[1]))[1]


def log(message):
    print(message, flush=True)


def load_gpx(path):
    root = ET.parse(path).getroot()
    namespace = root.tag.partition("}")[0] + "}" if root.tag.startswith("{") else ""
    routes = []
    for element in root:
        kind = element.tag.removeprefix(namespace)
        if kind not in ("trk", "rte"):
            continue
        parts = element.findall(namespace + "trkseg") if kind == "trk" else [element]
        point_tag = namespace + ("trkpt" if kind == "trk" else "rtept")
        paths = []
        for part in parts:
            points = []
            for point in part.findall(point_tag):
                p = coordinate((point.attrib["lon"], point.attrib["lat"]))
                if not (-180 <= p[0] <= 180 and -90 <= p[1] <= 90):
                    raise ValueError(f"Invalid coordinate: {p}")
                # The input uses ordinary lon/lat segments, not wrapped arcs.
                if points and abs(points[-1][0] - p[0]) > 180:
                    raise ValueError("A track crosses the antimeridian; unwrap it before segmentation")
                points.append(p)
            paths.append(points)
        routes.append({"id": f"route-{len(routes) + 1:03d}",
                       "name": element.findtext(namespace + "name", default="Unnamed route"),
                       "source_type": kind, "source_file": str(path),
                       "source_track_index": len(routes) + 1, "paths": paths})
    if not routes:
        raise ValueError("No tracks or routes found in GPX")
    return routes


def load_gpx_files(paths):
    """Load all tracks into one network with unique IDs and file provenance."""
    routes = []
    for path in paths:
        for route in load_gpx(path):
            route["id"] = f"route-{len(routes) + 1:03d}"
            routes.append(route)
    return routes


def features(path):
    return json.loads(Path(path).read_text())["features"]


def line_parts(geometry):
    if geometry.geom_type in ("LineString", "LinearRing"):
        yield geometry
    elif geometry.geom_type == "Polygon":
        yield geometry.exterior
        yield from geometry.interiors
    elif hasattr(geometry, "geoms"):
        for child in geometry.geoms:
            yield from line_parts(child)


def intersection_points(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == "Point":
        yield coordinate(geometry.coords[0])
    elif geometry.geom_type in ("LineString", "LinearRing"):
        yield coordinate(geometry.coords[0])
        yield coordinate(geometry.coords[-1])
    elif hasattr(geometry, "geoms"):
        for child in geometry.geoms:
            yield from intersection_points(child)


def near_box(p, tolerance):
    lat_delta = tolerance / 110000 + 1e-9
    lon_delta = tolerance / (110000 * max(0.001, math.cos(math.radians(p[1])))) + 1e-9
    return box(p[0] - lon_delta, p[1] - lat_delta, p[0] + lon_delta, p[1] + lat_delta)


def nearest_fraction(p, a, b):
    """Minimize WGS84 distance along the input's linear lon/lat edge."""
    def at(t):
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

    lo, hi = 0.0, 1.0
    ratio = (math.sqrt(5) - 1) / 2
    left, right = hi - ratio * (hi - lo), lo + ratio * (hi - lo)
    dl, dr = metres(p, at(left)), metres(p, at(right))
    for _ in range(48):
        if dl < dr:
            hi, right, dr = right, left, dl
            left = hi - ratio * (hi - lo)
            dl = metres(p, at(left))
        else:
            lo, left, dl = left, right, dr
            right = lo + ratio * (hi - lo)
            dr = metres(p, at(right))
    choices = [(metres(p, a), 0.0, a), (metres(p, b), 1.0, b)]
    t = (lo + hi) / 2
    q = coordinate(at(t))
    choices.append((metres(p, q), t, q))
    return min(choices)


class NetworkBuilder:
    def __init__(self, routes, country_features, border_features, post_features, tolerance=1000,
                 zone_features=None, country_statuses=None):
        self.routes = routes
        self.tolerance = tolerance
        self.ferry_ids = {r["id"] for r in routes if r["name"].lstrip().casefold().startswith("ferry")}
        self.shipping_ids = {r["id"] for r in routes if r["name"].lstrip().casefold().startswith("shipping ")}
        self.non_intersecting_ids = self.ferry_ids | self.shipping_ids
        self.countries = []
        iso_candidates = defaultdict(list)
        for feature in country_features:
            properties = feature.get("properties", {})
            code = properties.get("ADM0_A3")
            if not isinstance(code, str) or not code.strip():
                raise ValueError("Country feature must have a non-empty ADM0_A3 identifier")
            geom = shapely.make_valid(shape(feature["geometry"]))
            self.countries.append((code, geom))
            for field in ("ISO_A2", "ISO_A2_EH"):
                iso = properties.get(field)
                if isinstance(iso, str) and len(iso) == 2 and iso.isalpha():
                    iso_candidates[iso.upper()].append((code != properties.get("ISO_A3"), code != properties.get("ISO_A3_EH"), code))
        self.countries.sort(key=lambda item: (item[1].area, item[0]))
        self.country_tree = STRtree([g for _, g in self.countries])
        self.country_statuses = dict(extract_country_statuses(country_features))
        if country_statuses:
            for code, status in country_statuses.items():
                if isinstance(code, str) and code.strip() and isinstance(status, int) and not isinstance(status, bool) and status in range(4):
                    self.country_statuses[code.strip().upper()] = status
        self.zones = []
        for feature in (zone_features or ()):
            properties = feature.get("properties") if isinstance(feature, dict) else None
            zone_id = (properties.get("id") or properties.get("documentId")) if isinstance(properties, dict) else None
            if zone_id is None and isinstance(feature, dict):
                zone_id = feature.get("id") or feature.get("documentId")
            if not isinstance(zone_id, str) or not zone_id.strip():
                raise ValueError("Zone feature must have a non-empty id or documentId")
            geom = shapely.make_valid(shape(feature["geometry"]))
            self.zones.append((zone_id.strip(), geom))
        self.zones.sort(key=lambda item: (item[1].area, item[0]))
        self.zone_tree = STRtree([g for _, g in self.zones])
        iso_codes = {iso: min(candidates)[2] for iso, candidates in iso_candidates.items()}
        normalized = []
        for feature in border_features:
            p = feature.get("properties", {})
            if "id" in p:
                normalized.append(feature)
                continue
            if p.get("osm_way_id") is None:
                raise ValueError("Border feature must have an id or osm_way_id")
            a, b = p.get("iso_a"), p.get("iso_b")
            pair_key = sorted(str(code).upper() if code else "unknown" for code in (a, b))
            properties = dict(p, id=f"osm-way-{p['osm_way_id']}-{'-'.join(pair_key)}",
                              country1=iso_codes.get(str(a).upper()), country2=iso_codes.get(str(b).upper()))
            normalized.append({**feature, "properties": properties})
        border_features = normalized
        self.border_features = border_features
        self.border_country_pairs = {}
        for feature in border_features:
            properties = feature.get("properties", {})
            first, second = properties.get("country1"), properties.get("country2")
            if isinstance(first, str) and isinstance(second, str) and first and second and first != second:
                self.border_country_pairs[str(properties["id"])] = frozenset((first, second))
        self.posts = {str(f["properties"]["id"]): {
            "id": str(f["properties"]["id"]), "name": f["properties"].get("name", ""),
            "coordinate": coordinate(f["geometry"]["coordinates"]),
            "countries": f["properties"].get("countries"),
        } for f in post_features if f.get("geometry", {}).get("type") == "Point"}
        self.border_posts = {str(f["properties"]["id"]):
                             set(f["properties"].get("border_posts") or ()) & self.posts.keys()
                             for f in border_features}
        self.explicit_border_posts = {bid: set(ids) for bid, ids in self.border_posts.items()}
        posts_by_pair = defaultdict(set)
        for feature in border_features:
            p = feature["properties"]
            pair = frozenset((p.get("country1"), p.get("country2")))
            if None not in pair and len(pair) == 2:
                posts_by_pair[pair].update(self.border_posts[str(p["id"])])
        # Some exported borders occur twice, with country1/country2 reversed,
        # but only one copy lists its posts. Both copies must use the same cut.
        for feature in border_features:
            p = feature["properties"]
            self.border_posts[str(p["id"])].update(posts_by_pair[frozenset((p.get("country1"), p.get("country2")))])
        self.post_ids = sorted(self.posts)
        self.post_tree = STRtree([Point(self.posts[post_id]["coordinate"]) for post_id in self.post_ids])
        self.post_borders = defaultdict(set)
        for bid, ids in self.border_posts.items():
            for post_id in ids:
                self.post_borders[post_id].add(bid)
        self.post_country_pairs = defaultdict(set)
        for post_id, post in self.posts.items():
            countries = post.get("countries")
            if isinstance(countries, str):
                codes = [code.strip() for code in countries.split("-") if code.strip()]
                if len(codes) == 2 and codes[0] != codes[1]:
                    self.post_country_pairs[post_id].add(frozenset(codes))
            for border_id in self.post_borders[post_id]:
                pair = self.border_country_pairs.get(border_id)
                if pair:
                    self.post_country_pairs[post_id].add(pair)
        # Pristine source geometry so a rebuild pass can re-apply the current
        # coordinate snaps from scratch rather than compounding them.
        self.original_paths = {route["id"]: [list(path) for path in route["paths"]] for route in self.routes}
        self.coordinate_snap = {}
        self.reset_build_state()
        self.report = {"tolerance_m": tolerance, "split_method": "border_crossings_adjusted_to_nearby_posts_and_inter_route_junctions",
                       "border_post_crossing_radius_m": BORDER_POST_CROSSING_RADIUS_M,
                       "border_post_track_distance_m": BORDER_POST_TRACK_DISTANCE_M,
                       "country_sampling_max_step_m": 1000, "country_min_segment_fraction": COUNTRY_MIN_FRACTION,
                       "zone_min_segment_fraction": ZONE_MIN_FRACTION,
                       "warnings": []}
        missing_pairs = sum("osm_way_id" in f.get("properties", {}) and
                            str(f["properties"]["id"]) not in self.border_country_pairs
                            for f in border_features)
        self.report["border_ways_without_country_pair"] = missing_pairs
        if missing_pairs:
            self.report["warnings"].append(f"{missing_pairs} OSM border ways have no mapped country pair; country-specific post checks and oscillation suppression cannot be applied to those ways.")

    def reset_build_state(self):
        """Clear the per-pass geometry/topology state so build() can re-run.

        Called before each segmentation pass. It does not touch the country,
        border, post or zone inputs (those are built once in __init__), only the
        structures derived from the (possibly coordinate-snapped) track paths.
        """
        self.edges = []
        self.edge_lookup = {}
        self.owners = []
        self.edge_parts = []
        self.incident = defaultdict(set)
        self.cuts = defaultdict(dict)
        self.events = defaultdict(set)
        self.post_matches = defaultdict(set)
        self.crossing_lines = defaultdict(list)
        self.relocated_crossing_posts = defaultdict(set)
        self.relocated_genuine_crossings = set()
        self.near_pairs = set()
        self.forced = set()

    def apply_coordinate_snaps(self):
        """Rewrite the source paths from pristine geometry using coordinate_snap.

        Starting from the untouched original paths keeps repeated passes
        idempotent: each pass applies the full accumulated snap map once, so a
        chain A->B->C collapses correctly without order effects.
        """
        snap = self.coordinate_snap

        def resolve(p):
            seen = set()
            while p in snap and p not in seen:
                seen.add(p)
                p = snap[p]
            return p

        for route in self.routes:
            route["paths"] = [[resolve(p) for p in path]
                              for path in self.original_paths[route["id"]]]

    def index_source(self):
        original_edges = 0
        for route in self.routes:
            edge_mode = "ferry" if route["id"] in self.ferry_ids else "shipping" if route["id"] in self.shipping_ids else "land"
            route["edge_paths"] = []
            for part_index, path in enumerate(route["paths"]):
                self.forced.update(path[:1] + path[-1:])
                ordered = []
                for a, b in zip(path, path[1:]):
                    if a == b:
                        continue
                    original_edges += 1
                    key = edge_key(a, b)
                    # Maritime geometry must not share cuts with a coincident
                    # land edge (or with the other transport mode).
                    lookup_key = (edge_mode, key)
                    if lookup_key not in self.edge_lookup:
                        eid = len(self.edges)
                        self.edge_lookup[lookup_key] = eid
                        self.edges.append(key)
                        self.owners.append(set())
                        self.edge_parts.append(set())
                        self.incident[a].add(eid)
                        self.incident[b].add(eid)
                    eid = self.edge_lookup[lookup_key]
                    self.owners[eid].add(route["id"])
                    self.edge_parts[eid].add((route["id"], part_index))
                    direction = 1 if key[0] == a else -1
                    ordered.append((eid, direction))
                route["edge_paths"].append(ordered)
        if not self.edges:
            raise ValueError("The GPX has no nonzero track edges")
        self.lines = np.array([LineString(edge) for edge in self.edges], dtype=object)
        self.land_edge_ids = np.array([i for i, owners in enumerate(self.owners)
                                       if owners - self.non_intersecting_ids], dtype=np.intp)
        self.land_lines = self.lines[self.land_edge_ids]
        self.land_tree = STRtree(self.land_lines)
        self.report.update(original_routes=len(self.routes),
                           original_points=sum(len(p) for r in self.routes for p in r["paths"]),
                           original_nonzero_edges=original_edges,
                           unique_source_edges=len(self.edges),
                           duplicate_source_edges=original_edges - len(self.edges))
        log(f"Indexed {len(self.routes)} routes, {len(self.edges):,} unique source edges")

    def add_cut(self, eid, p, event=None):
        a, b = self.edges[eid]
        dx, dy = b[0] - a[0], b[1] - a[1]
        t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)
        if t <= 1e-10:
            p = a
        elif t >= 1 - 1e-10:
            p = b
        else:
            self.cuts[eid][p] = t
        if event:
            self.events[p].add(event)
        return p

    def break_points_on(self, eid):
        """Existing split points on an edge: its endpoints and every prior cut.

        A crossing snapped onto one of these cannot create a new sub-segment,
        because the two share an exact coordinate once snapped.
        """
        a, b = self.edges[eid]
        yield a
        yield b
        yield from self.cuts.get(eid, {})

    def snap_crossing(self, eid, q, limit_m):
        """Move a crossing on an edge onto the nearest existing break point.

        Returns the break point when q lies within limit_m of one (so no very
        short segment is carved off), otherwise returns q unchanged. Only
        movable crossings (route intersections and near-junction projections)
        are snapped; border crossings and source vertices are never moved.
        """
        if limit_m <= 0:
            return q
        nearest = min(self.break_points_on(eid), key=lambda point: metres(q, point))
        return nearest if metres(q, nearest) < limit_m else q

    def snap_intersection(self, i, j, p, limit_m):
        """Pick a shared coordinate for a crossing of edges i and j.

        When the crossing lands within limit_m of an existing break point on
        either edge, return that break point so the crossing is moved onto it;
        both edges are then cut at the identical coordinate, keeping the routes
        joined at one node instead of leaving a sub-10 m stub. A route endpoint
        wins ties because that is where the terminating track should meet the
        crossing. Otherwise the crossing stays where shapely placed it.
        """
        if limit_m <= 0:
            return p
        candidates = []
        for eid in (i, j):
            for point in self.break_points_on(eid):
                distance = metres(p, point)
                if distance < limit_m:
                    # Prefer forced endpoints, then the closest point.
                    candidates.append((point not in self.forced, distance, point))
        return min(candidates)[2] if candidates else p

    def node_intersections(self):
        count = 0
        snapped = 0
        for start in range(0, len(self.land_lines), 20000):
            local, other = self.land_tree.query(self.land_lines[start:start + 20000], predicate="intersects")
            first = local + start
            mask = first < other
            first, other = self.land_edge_ids[first[mask]], self.land_edge_ids[other[mask]]
            # A track crossing or retracing itself must remain one ordered path.
            # Only land routes participate in interior intersections.
            mask = np.array([bool(self.owners[i] - self.non_intersecting_ids)
                             and bool(self.owners[j] - self.non_intersecting_ids)
                             and len((self.owners[i] | self.owners[j]) - self.non_intersecting_ids) > 1
                             for i, j in zip(first, other)], dtype=bool)
            first, other = first[mask], other[mask]
            intersections = shapely.intersection(self.lines[first], self.lines[other])
            for i, j, geometry in zip(first, other, intersections):
                for p in intersection_points(geometry):
                    # Shared sampled vertices are already noded by edge keys.
                    inserted = p not in self.edges[i] or p not in self.edges[j]
                    event = "intersection" if inserted else None
                    # Move the crossing onto a nearby existing break point when
                    # it would otherwise carve off a sub-10 m segment -- most
                    # often a route endpoint that terminates a few decimetres
                    # from where it crosses another track. The chosen point is
                    # written to BOTH edges, so the two routes still meet
                    # exactly there (the other edge gains a vertex at it).
                    target = self.snap_intersection(int(i), int(j), p, MIN_INTERSECTION_SEGMENT_M)
                    if target != p:
                        p = target
                        inserted = p not in self.edges[i] or p not in self.edges[j]
                        snapped += 1
                    self.add_cut(int(i), p, event)
                    self.add_cut(int(j), p, event)
                    count += int(inserted)
        self.report["intersection_cut_events"] = count
        self.report["intersection_crossings_snapped"] = snapped
        self.report["min_intersection_segment_m"] = MIN_INTERSECTION_SEGMENT_M
        log(f"Noded route crossings ({count:,} cut events, {snapped:,} crossings snapped to a shared break point)")

    def cut_boundaries(self):
        boundaries = defaultdict(set)
        for feature in self.border_features:
            border_id = str(feature["properties"]["id"])
            for line in line_parts(shape(feature["geometry"])):
                # Index only ways that actually touch a land track; global OSM
                # extracts can contain millions of unrelated border edges.
                if not len(self.land_tree.query(line, predicate="intersects")):
                    continue
                points = [coordinate(p) for p in line.coords]
                for a, b in zip(points, points[1:]):
                    if a != b:
                        boundaries[edge_key(a, b)].add("border:" + border_id)
        keys = list(boundaries)
        tree = STRtree([LineString(key) for key in keys])
        crossed = set()
        crossings = set()
        for start in range(0, len(self.land_lines), 20000):
            local, other = tree.query(self.land_lines[start:start + 20000], predicate="intersects")
            first = self.land_edge_ids[local + start]
            intersections = shapely.intersection(self.lines[first], tree.geometries[other])
            for eid, boundary_id, geometry in zip(first, other, intersections):
                for p in intersection_points(geometry):
                    for tag in boundaries[keys[boundary_id]]:
                        border_id = tag.split(":", 1)[1]
                        crossings.add((int(eid), p, border_id, keys[boundary_id]))
                        crossed.add(border_id)
        crossing_posts = {point: self.nearby_post_ids(point, BORDER_POST_CROSSING_RADIUS_M)
                          for _, point, _, _ in crossings}
        post_edges = {post_id: [int(self.land_edge_ids[local]) for local in
                                self.land_tree.query(near_box(self.posts[post_id]["coordinate"], BORDER_POST_TRACK_DISTANCE_M))]
                      for post_id in set().union(*crossing_posts.values())} if crossing_posts else {}
        relevant_edges = {edge for edge, _, _, _ in crossings}
        relevant_edges.update(edge for edges in post_edges.values() for edge in edges)
        edge_occurrences = defaultdict(list)
        part_crossings = defaultdict(list)
        for route in self.routes:
            for part_index, ordered in enumerate(route["edge_paths"]):
                part = (route["id"], part_index)
                for index, (edge, direction) in enumerate(ordered):
                    if edge in relevant_edges:
                        edge_occurrences[(part, edge)].append((index, direction))

        def positions(part, edge, point):
            a, b = self.edges[edge]
            dx, dy = b[0] - a[0], b[1] - a[1]
            t = max(0.0, min(1.0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy)))
            return [index + (t if direction == 1 else 1 - t)
                    for index, direction in edge_occurrences[(part, edge)]]

        for edge, point, _, _ in crossings:
            for part in self.edge_parts[edge]:
                part_crossings[part].extend((position, point) for position in positions(part, edge, point))

        def stays_between_crossings(edge, point, candidate, projected):
            for part in self.edge_parts[edge]:
                starts = positions(part, edge, point)
                ends = positions(part, candidate, projected)
                if not any(not any(min(start, end) - 1e-9 <= other <= max(start, end) + 1e-9
                                   and other_point != point
                                   for other, other_point in part_crossings[part])
                           for start in starts for end in ends):
                    return False
            return True

        relocations = []
        for eid, p, border_id, line in sorted(crossings):
            pair = self.border_country_pairs.get(border_id)
            target_eid, target = eid, p
            selected_post = None
            for post_id in crossing_posts[p]:
                post_pairs = self.post_country_pairs[post_id]
                if pair and post_pairs and pair not in post_pairs:
                    continue
                post_point = self.posts[post_id]["coordinate"]
                candidates = []
                for candidate in post_edges[post_id]:
                    if not self.edge_parts[eid].issubset(self.edge_parts[candidate]):
                        continue
                    distance, _, point = nearest_fraction(post_point, *self.edges[candidate])
                    if distance < BORDER_POST_TRACK_DISTANCE_M and stays_between_crossings(eid, p, candidate, point):
                        candidates.append((distance, candidate, point))
                if candidates:
                    distance, target_eid, target = min(candidates)
                    selected_post = post_id
                    relocations.append({"border_id": border_id, "border_post_id": post_id,
                                        "original_crossing": p, "track_point": target,
                                        "post_crossing_distance_m": round(metres(p, post_point), 3),
                                        "post_track_distance_m": round(distance, 3)})
                    if pair:
                        a, b = line
                        dx, dy = b[0] - a[0], b[1] - a[1]
                        sides = [dx * (v[1] - a[1]) - dy * (v[0] - a[0]) for v in self.edges[eid]]
                        if sides[0] * sides[1] < 0:
                            self.relocated_genuine_crossings.add((target, pair))
                    break
            anchor = self.add_cut(target_eid, target, "border:" + border_id)
            if selected_post:
                self.relocated_crossing_posts[anchor].add(selected_post)
            if pair is not None:
                self.crossing_lines[(anchor, pair)].append(line)
        self.report["border_post_crossing_relocations"] = relocations
        self.report["intersected_border_ids"] = sorted(crossed)
        log(f"Intersected {len(crossed)} database border lines; adjusted {len(relocations)} crossings to nearby posts")

    def closest_components(self, p):
        nearby = {}
        for index in self.land_tree.query(near_box(p, self.tolerance)):
            eid = self.land_edge_ids[index]
            distance, t, q = nearest_fraction(p, *self.edges[eid])
            if distance <= self.tolerance + 1e-6:
                nearby[int(eid)] = (distance, t, q)
        unseen = set(nearby)
        while unseen:
            seed = min(unseen)
            stack, component = [seed], set()
            unseen.remove(seed)
            while stack:
                eid = stack.pop()
                component.add(eid)
                for vertex in self.edges[eid]:
                    for other in self.incident[vertex] & unseen:
                        unseen.remove(other)
                        stack.append(other)
            eid = min(component, key=lambda e: (nearby[e][0], e))
            yield eid, nearby[eid], component

    def match_near_junctions(self):
        seeds = set(self.forced)
        for p, edges in self.incident.items():
            land_edges = [e for e in edges if self.owners[e] - self.non_intersecting_ids]
            land_owners = set().union(*(self.owners[e] - self.non_intersecting_ids for e in land_edges))
            if len(land_edges) != 2 and len(land_owners) > 1:
                seeds.add(p)
        seeds.update(p for p, tags in self.events.items() if "intersection" in tags)
        # New cuts become structural vertices. Route ownership prevents a bend
        # or hairpin in a single route from being treated as a nearby junction.
        inserted_owners = defaultdict(set)
        for eid, points in self.cuts.items():
            for p in points:
                if p in seeds:
                    inserted_owners[p].update(self.owners[eid])
        matches = 0
        for p in sorted(seeds):
            owners = set(inserted_owners[p])
            for eid in self.incident.get(p, ()):
                owners.update(self.owners[eid])
            for eid, (_, _, q), component in self.closest_components(p):
                if any(p in self.edges[e] for e in component):
                    continue
                if not any((self.owners[e] - self.non_intersecting_ids) - owners for e in component):
                    continue
                if q == p:
                    # A ferry or shipping endpoint can land exactly inside a
                    # land edge. Split that land edge to connect the endpoint.
                    if p not in self.edges[eid] and p not in self.cuts[eid]:
                        self.add_cut(eid, p, "near_junction")
                        matches += 1
                    continue
                # Move the projected junction onto an existing break point when
                # it would otherwise split off a sub-10 m piece of this edge.
                q = self.snap_crossing(eid, q, MIN_INTERSECTION_SEGMENT_M)
                q = self.add_cut(eid, q, "near_junction")
                self.events[p].add("near_junction")
                self.near_pairs.add((p, q))
                matches += 1
        self.report["near_junction_matches"] = matches
        log(f"Matched {matches} nearby junctions within {self.tolerance:g} m")

    def cluster_endpoints(self):
        """Snap route endpoints that sit within a short radius onto one point.

        Tracks that start or end at the same real-world place are often
        digitized a few tens of metres apart. This rewrites every cluster of
        endpoints within ENDPOINT_CLUSTER_RADIUS_M to a single representative
        coordinate (one of the endpoints themselves) in the raw source paths,
        BEFORE indexing. As a result those tracks share one graph node, and any
        tiny terminal stub between an endpoint and an adjacent vertex collapses
        to a zero-length edge that index_source drops -- so no short self-loop
        is produced. Only terminal vertices move, by at most the radius.
        """
        radius = min(ENDPOINT_CLUSTER_RADIUS_M, self.tolerance)
        endpoints = sorted({p for route in self.routes for path in route["paths"]
                            if path for p in (path[0], path[-1])})
        self.report["endpoint_cluster_radius_m"] = radius
        if radius <= 0 or len(endpoints) < 2:
            self.report["endpoint_clusters"] = []
            return
        tree = STRtree([Point(p) for p in endpoints])
        parent = list(range(len(endpoints)))

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        for i, p in enumerate(endpoints):
            for j in tree.query(near_box(p, radius)):
                j = int(j)
                if j > i and metres(p, endpoints[j]) <= radius + 1e-6:
                    parent[find(i)] = find(j)
        clusters = defaultdict(list)
        for i in range(len(endpoints)):
            clusters[find(i)].append(endpoints[i])
        # Rewrite every clustered endpoint to the representative (the smallest
        # coordinate, so the choice is deterministic and is one of the inputs).
        snapped = 0
        report = []
        for coordinates in clusters.values():
            if len(coordinates) < 2:
                continue
            anchor = min(coordinates)
            for p in coordinates:
                if p != anchor:
                    self.coordinate_snap[p] = anchor
                    snapped += 1
            report.append({"anchor": anchor, "endpoints": sorted(coordinates),
                           "span_m": round(max(metres(a, b) for a in coordinates for b in coordinates), 3),
                           "routes": sorted({rid for p in coordinates for rid in self.routes_through_endpoint(p)})})
        self.apply_coordinate_snaps()
        self.report["endpoint_clusters"] = report
        log(f"Snapped {snapped} route endpoints into {len(report)} shared coordinates within {radius:g} m")

    def routes_through_endpoint(self, p):
        return sorted({route["id"] for route in self.routes
                       for path in route["paths"] if path and (path[0] == p or path[-1] == p)})

    def nearby_post_ids(self, p, radius=None):
        """Return posts close to a track vertex without changing that vertex."""
        radius = self.tolerance if radius is None else radius
        matches = []
        for index in self.post_tree.query(near_box(p, radius)):
            post_id = self.post_ids[int(index)]
            distance = metres(p, self.posts[post_id]["coordinate"])
            if distance <= radius + 1e-6:
                matches.append((distance, post_id))
        return [post_id for _, post_id in sorted(matches)]

    def match_posts(self):
        # Only name existing nodes. A nearby post is never a reason to split.
        for p in sorted(self.vertices):
            selected_posts = self.relocated_crossing_posts.get(p)
            for post_id in sorted(selected_posts) if selected_posts else self.nearby_post_ids(p):
                self.post_matches[p].add(post_id)
                self.events[p].add("border_post")
        self.report["matched_border_posts"] = len(set().union(*self.post_matches.values())) if self.post_matches else 0
        log(f"Matched {self.report['matched_border_posts']} existing border posts without moving track geometry")

    def make_atoms(self):
        self.atoms, self.atom_lookup, self.edge_atoms = [], {}, []
        self.atom_incident = defaultdict(set)
        for eid, (a, b) in enumerate(self.edges):
            values = [(0.0, a), (1.0, b)] + [(t, p) for p, t in self.cuts.get(eid, {}).items()]
            values.sort()
            points = []
            for _, p in values:
                if not points or points[-1] != p:
                    points.append(p)
            sequence = []
            for a, b in zip(points, points[1:]):
                key = edge_key(a, b)
                if key not in self.atom_lookup:
                    aid = len(self.atoms)
                    self.atom_lookup[key] = aid
                    self.atoms.append(key)
                    self.atom_incident[a].add(aid)
                    self.atom_incident[b].add(aid)
                aid = self.atom_lookup[key]
                sequence.append((aid, 1 if a == key[0] else -1))
            self.edge_atoms.append(sequence)
        log(f"Built {len(self.atoms):,} noded edges without country-polygon cuts")

    def atomic_path(self, path):
        ordered = []
        for eid, direction in path:
            items = self.edge_atoms[eid]
            ordered.extend(items if direction == 1 else [(a, -d) for a, d in reversed(items)])
        return ordered

    def path_points(self, ordered):
        points = []
        for aid, direction in ordered:
            a, b = self.atoms[aid]
            a, b = (a, b) if direction == 1 else (b, a)
            if not points:
                points.append(a)
            assert points[-1] == a
            points.append(b)
        return points

    def is_border_point(self, p):
        return any(tag.startswith("border:") for tag in self.events[p])

    def suppress_short_border_oscillations(self):
        """Remove paired short same-border cuts, retaining every source edge.

        A cut is retained if any track needs it independently or if it is a
        route endpoint or junction. Country pairs come from the border records;
        country polygons never determine where a route is split.
        """
        occurrences = defaultdict(int)
        matched = defaultdict(int)
        candidates = []
        protected = set()
        nearby_posts = {}
        for route in self.routes:
            if route["id"] in self.non_intersecting_ids:
                continue
            for part_index, ordered in enumerate(route["atomic_paths"]):
                points = self.path_points(ordered)
                crossing_events = []
                for index, point in enumerate(points):
                    tags = [tag[7:] for tag in self.events.get(point, ()) if tag.startswith("border:")]
                    pairs = {self.border_country_pairs.get(tag) for tag in tags}
                    if not pairs:
                        continue
                    for pair in pairs:
                        if pair is not None:
                            occurrences[(point, pair)] += 1
                    pair = next(iter(pairs)) if len(pairs) == 1 else None
                    genuine_crossing = (point, pair) in self.relocated_genuine_crossings
                    if pair is not None and 0 < index < len(points) - 1:
                        before, after = points[index - 1], points[index + 1]
                        for a, b in self.crossing_lines[(point, pair)]:
                            dx, dy = b[0] - a[0], b[1] - a[1]
                            side_before = dx * (before[1] - a[1]) - dy * (before[0] - a[0])
                            side_after = dx * (after[1] - a[1]) - dy * (after[0] - a[0])
                            if side_before * side_after < 0:
                                genuine_crossing = True
                                break
                    if point not in nearby_posts:
                        nearby_posts[point] = self.nearby_post_ids(point)
                    nearest_post = nearby_posts[point][0] if nearby_posts[point] else None
                    post_pairs = self.post_country_pairs.get(nearest_post, set())
                    post_matches_pair = nearest_post is not None and (not post_pairs or pair in post_pairs)
                    if pair is None or not genuine_crossing or not post_matches_pair or point in self.junctions or point in self.forced:
                        protected.update((point, item) for item in pairs if item is not None)
                        crossing_events.append((index, point, None))
                    else:
                        crossing_events.append((index, point, pair))
                i = 0
                while i + 1 < len(crossing_events):
                    start, p, pair = crossing_events[i]
                    stop, q, next_pair = crossing_events[i + 1]
                    if pair is None or pair != next_pair or any(vertex in self.junctions or vertex in self.forced for vertex in points[start + 1:stop]):
                        i += 1
                        continue
                    distance = 0.0
                    for a, b in zip(points[start:stop], points[start + 1:stop + 1]):
                        distance += metres(a, b)
                        if distance >= BORDER_OSCILLATION_LIMIT_M:
                            break
                    if distance >= BORDER_OSCILLATION_LIMIT_M:
                        i += 1
                        continue
                    first, second = (p, pair), (q, pair)
                    matched[first] += 1
                    matched[second] += 1
                    candidates.append((first, second, route["id"], part_index, distance))
                    i += 2
        protected.update(key for key, count in occurrences.items() if matched[key] != count)
        # A shared crossing is removable only if its paired crossing is too.
        changed = True
        while changed:
            changed = False
            for first, second, *_ in candidates:
                if first in protected or second in protected:
                    for key in (first, second):
                        if key not in protected:
                            protected.add(key)
                            changed = True
        removed = []
        for first, second, route_id, part_index, distance in candidates:
            if first in protected or second in protected:
                continue
            for point, pair in (first, second):
                self.events[point].difference_update(
                    tag for tag in list(self.events[point])
                    if tag.startswith("border:") and self.border_country_pairs.get(tag[7:]) == pair
                )
            removed.append({"route_id": route_id, "part_index": part_index,
                            "countries": sorted(first[1]), "first_crossing": first[0],
                            "second_crossing": second[0], "length_m": round(distance, 3),
                            "first_border_post_id": nearby_posts[first[0]][0],
                            "second_border_post_id": nearby_posts[second[0]][0]})
        self.report["suppressed_short_border_oscillations"] = removed
        log(f"Suppressed {len(removed)} short paired border-crossing oscillations")

    def make_segments(self):
        # Junctions depend on different routes' continuations, not geometric
        # degree: one track may cross itself or travel the same edge repeatedly.
        visits = defaultdict(lambda: defaultdict(set))
        for route in self.routes:
            route["atomic_paths"] = [self.atomic_path(p) for p in route["edge_paths"]]
            for ordered in route["atomic_paths"]:
                points = self.path_points(ordered)
                indices = [0, len(points) - 1] if route["id"] in self.non_intersecting_ids and points else range(len(points))
                for i in indices:
                    neighbors = [points[j] for j in (i - 1, i + 1) if 0 <= j < len(points)]
                    visits[points[i]][route["id"]].add(tuple(sorted(neighbors)))
        self.junctions = {p for p, owners in visits.items()
                          if len(owners) > 1 and len({frozenset(v) for v in owners.values()}) > 1}
        # Remember which junctions are genuine multi-route meeting points (from
        # route continuations) as opposed to near-junction promotions, so the
        # tiny-self-loop dissolve can safely demote only the movable ones.
        self.topological_junctions = set(self.junctions)
        self.junctions.update(p for pair in self.near_pairs for p in pair)
        for p in self.junctions:
            self.events[p].add("intersection")
        self.suppress_short_border_oscillations()
        segments = {}
        self.segment_atoms, self.route_refs, self.vertices = {}, {}, set()
        for route in self.routes:
            parts = []
            for ordered in route["atomic_paths"]:
                refs = []
                points = self.path_points(ordered)
                start = 0
                mode = "ferry" if route["id"] in self.ferry_ids else "shipping" if route["id"] in self.shipping_ids else "land"
                for end in range(1, len(ordered) + 1):
                    if end < len(ordered) and (mode in ("ferry", "shipping") or
                            (not self.is_border_point(points[end]) and points[end] not in self.junctions)):
                        continue
                    geometry = points[start:end + 1]
                    atoms = ordered[start:end]
                    direction = "forward"
                    if tuple(geometry) > tuple(reversed(geometry)):
                        geometry = list(reversed(geometry))
                        atoms = [(aid, -d) for aid, d in reversed(atoms)]
                        direction = "reverse"
                    # Identity depends only on geometry/mode; country labeling
                    # happens after all border/junction segments are finalized.
                    sid = digest("segment-", [mode, geometry])
                    if sid not in segments:
                        segments[sid] = {"id": sid, "country": None, "mode": mode,
                                         "coordinates": geometry, "atom_count": len(atoms),
                                         "length_m": sum(metres(a, b) for a, b in zip(geometry, geometry[1:]))}
                        self.segment_atoms[sid] = atoms
                    assert self.segment_atoms[sid] == atoms, "Segment id collision"
                    self.vertices.update((geometry[0], geometry[-1]))
                    refs.append({"segment_id": sid, "direction": direction})
                    start = end
                parts.append(refs)
            self.route_refs[route["id"]] = parts
        self.segments = sorted(segments.values(), key=lambda s: s["id"])
        self.report["ferry_routes"] = len(self.ferry_ids)
        self.report["shipping_routes"] = len(self.shipping_ids)
        self.report["inter_route_junctions"] = len(self.junctions)
        log(f"Assembled {len(self.segments):,} border/junction segments before assigning countries")
        # Keep which routes pass through each vertex so short-segment reporting
        # (run after final segment IDs are assigned) can name the routes that
        # meet at an intersection.
        self.point_routes = {point: sorted(owners) for point, owners in visits.items()}

    def routes_through(self, point):
        """Return (route_id, route_name) for every route passing through point."""
        names = {route["id"]: route["name"] for route in self.routes}
        return sorted(((rid, names.get(rid, rid)) for rid in self.point_routes.get(point, ())),
                      key=lambda item: item[0])

    def describe_point(self, point):
        """Explain why a segment boundary sits at point, in human terms.

        The cause is read from the same events that drive splitting: database
        border crossings (with the countries involved), inter-route junctions
        (with the routes that meet), near-junction matches, and route
        endpoints. The returned dict is both logged and stored in the report so
        the responsible input geometry can be located and fixed.
        """
        tags = self.events.get(point, set())
        causes = []

        border_ids = sorted(tag.split(":", 1)[1] for tag in tags if tag.startswith("border:"))
        for border_id in border_ids:
            pair = self.border_country_pairs.get(border_id)
            causes.append({"kind": "border_crossing", "border_id": border_id,
                           "countries": sorted(pair) if pair else None})

        routes_here = self.routes_through(point)
        if point in self.junctions:
            # A junction exists because two or more routes meet with different
            # continuations; list them so the crossing can be inspected.
            if any(point in pair for pair in self.near_pairs):
                causes.append({"kind": "near_junction",
                               "routes": [{"id": rid, "name": name} for rid, name in routes_here]})
            else:
                causes.append({"kind": "intersection",
                               "routes": [{"id": rid, "name": name} for rid, name in routes_here]})

        if point in self.forced:
            causes.append({"kind": "route_endpoint",
                           "routes": [{"id": rid, "name": name} for rid, name in routes_here]})

        if not causes:
            # Should not happen: every boundary is a border point or junction.
            causes.append({"kind": "unknown", "events": sorted(tags),
                           "routes": [{"id": rid, "name": name} for rid, name in routes_here]})
        return causes

    def report_short_segments(self):
        """Flag segments shorter than 1 km (and zero-length points) with cause.

        These usually come from two split-worthy features (a border crossing
        and a junction, or two crossings) falling almost on top of each other in
        the source tracks. Reporting the coordinates and the responsible routes
        or borders lets the input GPX/border data be corrected.
        """
        flagged = []
        for segment in self.segments:
            length = segment["length_m"]
            if length >= SHORT_SEGMENT_LIMIT_M:
                continue
            start, end = segment["coordinates"][0], segment["coordinates"][-1]
            is_point = len(segment["coordinates"]) == 1 or start == end
            entry = {
                "segment_id": segment["id"],
                "mode": segment["mode"],
                "length_m": round(length, 3),
                "point": is_point,
                "start": {"lon": start[0], "lat": start[1], "causes": self.describe_point(start)},
                "end": {"lon": end[0], "lat": end[1], "causes": self.describe_point(end)},
            }
            flagged.append(entry)

        flagged.sort(key=lambda e: e["length_m"])
        self.report["short_segments"] = flagged
        self.report["short_segment_limit_m"] = SHORT_SEGMENT_LIMIT_M

        # Segments below the intersection minimum are the ones snapping could
        # not remove (route-endpoint stubs, or near-duplicate tracks crossing
        # twice within metres). Surface them separately so the responsible input
        # geometry can be merged or trimmed.
        tiny = [e for e in flagged if e["length_m"] < MIN_INTERSECTION_SEGMENT_M]
        self.report["tiny_segments"] = tiny
        self.report["tiny_segment_limit_m"] = MIN_INTERSECTION_SEGMENT_M
        if tiny:
            self.report["warnings"].append(
                f"{len(tiny)} segments are shorter than {MIN_INTERSECTION_SEGMENT_M:g} m "
                f"({sum(e['point'] for e in tiny)} are single points). These were not removed by "
                "crossing snapping; check the input tracks for near-duplicate geometry or route "
                "endpoints that fall within metres of a junction. See tiny_segments.")
            log(f"WARNING: {len(tiny)} segments shorter than {MIN_INTERSECTION_SEGMENT_M:g} m remain "
                f"({sum(e['point'] for e in tiny)} single points) and need input fixes:")
            for entry in tiny:
                kind = "point" if entry["point"] else f"{entry['length_m']:.3f} m"
                log(f"  {kind} segment {entry['segment_id']} ({entry['mode']})")
                for label, boundary in (("start", entry["start"]), ("end", entry["end"])):
                    log(f"    {label}: lon={boundary['lon']}, lat={boundary['lat']}")
                    for cause in boundary["causes"]:
                        log(f"      {self.format_cause(cause)}")

        if not flagged:
            log(f"No segments shorter than {SHORT_SEGMENT_LIMIT_M:g} m")
            return
        self.report["warnings"].append(
            f"{len(flagged)} segments are shorter than {SHORT_SEGMENT_LIMIT_M:g} m "
            f"({sum(e['point'] for e in flagged)} are single points); see short_segments for coordinates and causes.")
        log(f"WARNING: {len(flagged)} segments shorter than {SHORT_SEGMENT_LIMIT_M:g} m "
            f"({sum(e['point'] for e in flagged)} single points):")
        for entry in flagged:
            kind = "point" if entry["point"] else f"{entry['length_m']:.1f} m"
            log(f"  {kind} segment {entry['segment_id']} ({entry['mode']})")
            for label, boundary in (("start", entry["start"]), ("end", entry["end"])):
                log(f"    {label}: lon={boundary['lon']}, lat={boundary['lat']}")
                for cause in boundary["causes"]:
                    log(f"      {self.format_cause(cause)}")

    @staticmethod
    def format_cause(cause):
        kind = cause["kind"]
        if kind == "border_crossing":
            countries = "/".join(cause["countries"]) if cause["countries"] else "unknown countries"
            return f"border crossing {cause['border_id']} ({countries})"
        if kind in ("intersection", "near_junction"):
            routes = ", ".join(f"{route['id']} \"{route['name']}\"" for route in cause["routes"]) or "no routes recorded"
            label = "intersection of routes" if kind == "intersection" else "near-junction match between routes"
            return f"{label}: {routes}"
        if kind == "route_endpoint":
            routes = ", ".join(f"{route['id']} \"{route['name']}\"" for route in cause["routes"]) or "no routes recorded"
            return f"route endpoint: {routes}"
        return f"{kind}: {cause.get('events', '')}"

    def assign_countries(self):
        """Label finalized segments with point-in-polygon samples, never cuts.

        Original edges are sampled at their midpoints, with additional samples
        for long edges so spacing is at most 1 km. Evidence is weighted by WGS84
        edge length. Countries are associated only when their sampled length
        reaches 10% of the full segment; raw evidence remains available.
        """
        needed = {aid for s in self.segments if s["mode"] != "ferry"
                  for aid, _ in self.segment_atoms[s["id"]]}
        samples, sample_atoms, weights = [], [], []
        for aid in sorted(needed):
            a, b = self.atoms[aid]
            length = metres(a, b)
            count = max(1, math.ceil(length / self.report["country_sampling_max_step_m"]))
            for i in range(count):
                t = (i + 0.5) / count
                samples.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
                sample_atoms.append(aid)
                weights.append(length / count)
        evidence = defaultdict(lambda: defaultdict(float))
        zone_evidence = defaultdict(lambda: defaultdict(float))
        overlapping = 0
        for start in range(0, len(samples), 20000):
            batch = samples[start:start + 20000]
            points = shapely.points(np.array(batch))
            local, country = self.country_tree.query(points, predicate="covered_by")
            choices = defaultdict(list)
            for i, j in zip(local, country):
                choices[int(i)].append(int(j))
            for i in range(len(batch)):
                candidates = choices[i]
                code = self.countries[min(candidates)][0] if candidates else None
                overlapping += int(len(candidates) > 1)
                index = start + i
                evidence[sample_atoms[index]][code] += weights[index]
            if self.zones:
                local_z, zone_idx = self.zone_tree.query(points, predicate="covered_by")
                for i, j in zip(local_z, zone_idx):
                    index = start + int(i)
                    zone_id = self.zones[int(j)][0]
                    zone_evidence[sample_atoms[index]][zone_id] += weights[index]
        self.atom_country_evidence = evidence
        self.atom_zone_evidence = zone_evidence
        multi_country = []
        ignored_memberships = 0
        matched_zones = 0
        for segment in self.segments:
            totals = defaultdict(float)
            zone_totals = defaultdict(float)
            if segment["mode"] != "ferry":
                for aid, _ in self.segment_atoms[segment["id"]]:
                    for code, weight in evidence[aid].items():
                        totals[code] += weight
                    for zone_id, weight in zone_evidence[aid].items():
                        zone_totals[zone_id] += weight
            candidates = significant_countries(totals, segment["length_m"])
            ignored = sorted(code for code in totals if code is not None and code not in candidates)
            ignored_memberships += len(ignored)
            segment["countries"] = candidates
            segment["ignored_countries"] = ignored
            segment["country"] = None
            segment["country_evidence"] = [{"country": code, "sampled_length_m": round(totals[code], 3)}
                                           for code in sorted(totals, key=lambda c: c or "")]
            if segment["mode"] == "ferry":
                status = "ferry"
            elif len(candidates) == 1:
                segment["country"] = candidates[0]
                status = "assigned"
            elif candidates:
                status = "multi_country"
                multi_country.append({"segment_id": segment["id"], "countries": candidates})
                percentages = ", ".join(f"{code}: {100 * totals[code] / segment['length_m']:.2f}%" for code in candidates)
                log(f"Multi-country segment {segment['id']}: {percentages} (of total segment length)")
            else:
                status = "unassigned"
            segment["country_status"] = status
            overlanding = overlanding_status(candidates, self.country_statuses)
            if overlanding is not None:
                segment["overlanding"] = overlanding
            else:
                segment.pop("overlanding", None)
            zone_id = matched_zone(zone_totals, segment["length_m"]) if segment["mode"] != "ferry" else None
            if zone_id is not None:
                segment["zone"] = zone_id
                matched_zones += 1
            else:
                segment.pop("zone", None)
        self.report["multi_country_segments"] = multi_country
        self.report["ignored_country_memberships"] = ignored_memberships
        self.report["overlapping_country_samples"] = overlapping
        self.report["country_samples"] = len(samples)
        self.report["zone_segments"] = matched_zones
        if overlapping:
            self.report["warnings"].append("Overlapping polygons at country samples: the smallest-area polygon wins, then country id.")
        log(f"Assigned country lists using polygon point samples; {len(multi_country)} multi-country segments")

    def match_country_transition_posts(self):
        """Associate nearby posts after countries are known, without changing topology.

        Existing nodes, coordinates, segment IDs and connections remain as
        built. Multiple distinct nodes may refer to the same border post.
        """
        segments = {segment["id"]: segment for segment in self.segments}
        matches, unmatched = [], []
        for node in self.nodes:
            if node.get("border_post_match_method") == "country_transition":
                # Re-evaluate prior extended matches so a rerun reflects the
                # current post database and produces the same report.
                node["border_post_id"] = None
                node.pop("border_post_match_distance_m", None)
                node.pop("border_post_match_method", None)
                node["kinds"] = [kind for kind in node["kinds"] if kind != "border_post"]
            memberships = [set(segments[connection["segment_id"]]["countries"])
                           for connection in node["connections"]]
            pairs = {frozenset((a, b))
                     for i, first in enumerate(memberships) if first
                     for second in memberships[i + 1:] if second and first.isdisjoint(second)
                     for a in first for b in second if a != b}
            if not pairs or node["border_post_id"]:
                continue
            candidates = []
            for post_id in self.nearby_post_ids(node["coordinate"], COUNTRY_TRANSITION_POST_TOLERANCE_M):
                post_pairs = self.post_country_pairs[post_id]
                # Known country pairs rule out unrelated crossings near a
                # tripoint; records without country metadata remain eligible.
                if post_pairs and not pairs.intersection(post_pairs):
                    continue
                candidates.append(post_id)
            if not candidates:
                unmatched.append({"node_id": node["id"], "coordinate": node["coordinate"],
                                  "country_pairs": [sorted(pair) for pair in sorted(pairs, key=lambda pair: sorted(pair))]})
                continue
            post_id = candidates[0]
            distance = metres(node["coordinate"], self.posts[post_id]["coordinate"])
            node["border_post_id"] = post_id
            node["border_post_match_distance_m"] = round(distance, 3)
            node["border_post_match_method"] = "country_transition"
            node["kinds"] = sorted(set(node["kinds"]) | {"border_post"})
            matches.append({"node_id": node["id"], "border_post_id": post_id,
                            "distance_m": round(distance, 3),
                            "country_pairs": [sorted(pair) for pair in sorted(pairs, key=lambda pair: sorted(pair))]})
        self.report["country_transition_border_post_radius_m"] = COUNTRY_TRANSITION_POST_TOLERANCE_M
        self.report["country_transition_border_post_matches"] = matches
        self.report["unmatched_country_transition_nodes"] = unmatched
        self.report["matched_border_posts"] = sum(bool(node["border_post_id"]) for node in self.nodes)
        suffix = " different-country junctions have no compatible border post within 3 km."
        self.report["warnings"] = [warning for warning in self.report["warnings"] if not warning.endswith(suffix)]
        if unmatched:
            self.report["warnings"].append(f"{len(unmatched)}{suffix}")
        log(f"Associated {len(matches)} additional different-country junctions with nearby border posts; {len(unmatched)} unmatched")

    def make_nodes(self):
        points = sorted(self.vertices)
        tree = STRtree([Point(p) for p in points])
        unassigned = set(range(len(points)))
        self.node_for_vertex, self.nodes = {}, []
        index = {p: i for i, p in enumerate(points)}
        endpoint_conflicts = defaultdict(set)
        for segment in self.segments:
            start, end = segment["coordinates"][0], segment["coordinates"][-1]
            if start != end and segment["length_m"] >= MIN_INTERSECTION_SEGMENT_M:
                endpoint_conflicts[index[start]].add(index[end])
                endpoint_conflicts[index[end]].add(index[start])

        def compatible_members(candidates):
            members = set()
            for candidate in sorted(candidates):
                if endpoint_conflicts[candidate].isdisjoint(members):
                    members.add(candidate)
            return members

        preferred = {}
        for p, ids in self.post_matches.items():
            if p not in self.vertices:
                continue
            order = sorted(ids, key=lambda post_id: (metres(p, self.posts[post_id]["coordinate"]), post_id))
            preferred[p] = order[0]
            if len(order) > 1:
                self.report["warnings"].append(f"Multiple border posts near {p}: chose {order[0]} from {order}.")
        groups = []
        # Group every anchor of one post under the existing Firestore id.
        for post_id in sorted(set(preferred.values())):
            anchor = self.posts[post_id]["coordinate"]
            members = {i for i in tree.query(near_box(anchor, self.tolerance))
                       if i in unassigned and metres(anchor, points[i]) <= self.tolerance + 1e-6
                       and preferred.get(points[i], post_id) == post_id}
            members = compatible_members(members)
            if members:
                groups.append((post_id, anchor, members))
                unassigned.difference_update(members)
        links = defaultdict(set)
        for p, q in self.near_pairs:
            links[index[p]].add(index[q])
            links[index[q]].add(index[p])
        while unassigned:
            seed = min(unassigned)
            component, stack = {seed}, [seed]
            while stack:
                for other in links[stack.pop()] & unassigned - component:
                    component.add(other)
                    stack.append(other)
            choices = []
            for candidate in sorted(component):
                distances = {i: metres(points[candidate], points[i]) for i in component}
                members = {i for i, distance in distances.items() if distance <= self.tolerance + 1e-6}
                members = compatible_members(members)
                choices.append((-len(members), max(distances[i] for i in members), candidate, members))
            _, _, seed, members = min(choices, key=lambda item: item[:3])
            anchor = points[seed]
            groups.append((None, anchor, members))
            unassigned.difference_update(members)
        for post_id, anchor, members in groups:
            anchors = [points[i] for i in sorted(members)]
            node_id = post_id or digest("node-", anchors)
            kinds, border_ids = set(), set()
            if post_id:
                border_ids.update(self.post_borders[post_id])
            for p in anchors:
                self.node_for_vertex[p] = node_id
                for event in self.events[p]:
                    if event.startswith("border:"):
                        border_ids.add(event.split(":", 1)[1])
                        kinds.add("border_crossing")
                    else:
                        kinds.add(event)
                if p in self.forced:
                    kinds.add("route_endpoint")
                if p in self.junctions:
                    kinds.add("intersection")
            self.nodes.append({"id": node_id, "coordinate": anchor, "geohash": geohash(anchor),
                               "border_post_id": post_id, "border_ids": sorted(border_ids),
                               "kinds": sorted(kinds or {"cycle_anchor"}), "anchors": anchors,
                               "connections": []})
        nodes_by_id = {n["id"]: n for n in self.nodes}
        for point, post_ids in self.relocated_crossing_posts.items():
            if point in self.node_for_vertex:
                node = nodes_by_id[self.node_for_vertex[point]]
                if not node["border_post_id"]:
                    node["border_post_id"] = min(post_ids, key=lambda post_id: (metres(point, self.posts[post_id]["coordinate"]), post_id))
                    node["kinds"] = sorted(set(node["kinds"]) | {"border_post"})
        for segment in self.segments:
            for end, p in [("start", segment["coordinates"][0]), ("end", segment["coordinates"][-1])]:
                node_id = self.node_for_vertex[p]
                segment[end + "_node"] = node_id
                nodes_by_id[node_id]["connections"].append({"segment_id": segment["id"], "end": end})
        self.nodes.sort(key=lambda n: n["id"])
        self.report["matched_border_posts"] = sum(n["border_post_id"] is not None for n in self.nodes)
        self.report["max_node_anchor_distance_m"] = max(metres(n["coordinate"], p) for n in self.nodes for p in n["anchors"])
        unresolved = [(p, q) for p, q in sorted(self.near_pairs)
                      if self.node_for_vertex[p] != self.node_for_vertex[q]
                      and index[q] not in endpoint_conflicts[index[p]]]
        self.report["ambiguous_near_junctions"] = [{"first_anchor": p, "second_anchor": q} for p, q in unresolved]
        if unresolved:
            self.report["warnings"].append(f"{len(unresolved)} nearby junction matches could not share a node without conflicting with other node matches.")
        log(f"Built {len(self.nodes):,} nodes, reusing {sum(n['border_post_id'] is not None for n in self.nodes)} border-post ids")

    def plan_self_loop_snaps(self):
        """Queue source-coordinate snaps that remove tiny self-loop segments.

        A segment whose start_node == end_node spans a node back to itself; when
        it is shorter than the limit it is not a meaningful graph edge. The two
        boundary coordinates both belong to one node, so collapsing them to a
        single coordinate in the source geometry makes the degenerate edge
        vanish (index_source drops the zero-length edge) while the surrounding
        geometry -- and thus every route's shape -- is preserved. The coordinate
        that is kept is the most semantically anchored one (border crossing,
        then route endpoint, then junction), so borders and termini do not move.
        Returns the number of new snaps queued; build() re-runs while > 0.
        """
        limit = MIN_INTERSECTION_SEGMENT_M

        def keep_rank(p):
            # Lower sorts first == preferred to KEEP (snap the other onto it).
            if self.is_border_point(p):
                return 0
            if p in self.forced:
                return 1
            if p in self.topological_junctions:
                return 2
            return 3

        def resolve(p):
            while p in self.coordinate_snap:
                p = self.coordinate_snap[p]
            return p

        added = 0
        for segment in self.segments:
            if segment["start_node"] != segment["end_node"] or segment["length_m"] >= limit:
                continue
            coordinates = segment["coordinates"]
            p0, p1 = coordinates[0], coordinates[-1]
            if p0 == p1:
                # Out-and-back spur: the route leaves the node and returns to the
                # same coordinate. Collapse the whole spur by snapping its
                # interior vertices onto the shared endpoint, dropping the tiny
                # dead-end geometry (below the limit it is not a real segment).
                keep = resolve(p0)
                for interior in coordinates[1:-1]:
                    if resolve(interior) != keep:
                        self.coordinate_snap[interior] = keep
                        added += 1
                continue
            keep, drop = sorted((p0, p1), key=keep_rank)
            keep = resolve(keep)
            if resolve(drop) == keep:
                continue
            self.coordinate_snap[drop] = keep
            added += 1
        return added

    def preserve_source_geometry(self):
        """Keep compatibility metadata without adding border-post connectors."""
        for segment in self.segments:
            segment["source_core_range"] = [0, len(segment["coordinates"])]
            segment["endpoint_connections"] = []
            segment["source_length_m"] = segment["length_m"]
        self.report["border_post_endpoint_connections"] = []

    @staticmethod
    def segment_id_ends(segment):
        """5-character geohashes of a segment's start and end points, in sorted order.

        Sorting keeps the ID unchanged when a segment is reversed.
        """
        coordinates = segment["coordinates"]
        return sorted((geohash(coordinates[0], SEGMENT_ID_GEOHASH_PRECISION),
                       geohash(coordinates[-1], SEGMENT_ID_GEOHASH_PRECISION)))

    def assign_segment_ids(self):
        """Name edges by the geohashes of their start and end points, preserving parallel edges."""
        groups = defaultdict(list)
        for segment in self.segments:
            groups["-".join(self.segment_id_ends(segment))].append(segment)

        # A source track and occurrence identify parallel alternatives without
        # depending on their intermediate geometry. The route's order among
        # all input files is not used when source provenance is available.
        owners = defaultdict(list)
        by_id = {segment["id"]: segment for segment in self.segments}
        for route in self.routes:
            counts = defaultdict(int)
            source = (route.get("source_file", ""), route.get("source_track_index", route["id"]))
            for part_index, refs in enumerate(self.route_refs[route["id"]]):
                for ref in refs:
                    segment = by_id[ref["segment_id"]]
                    key = (part_index, *self.segment_id_ends(segment))
                    counts[key] += 1
                    owners[segment["id"]].append((*source, part_index, counts[key]))

        remap = {}
        for base, segments in groups.items():
            for segment in segments:
                old = segment["id"]
                new = base if len(segments) == 1 else base + "-" + digest("", min(owners[old]))[:12]
                remap[old] = new
                segment["legacy_id"] = old
                segment["id"] = new
        if len(set(remap.values())) != len(remap):
            raise ValueError("Cannot uniquely identify parallel segments from their source tracks")
        self.segment_atoms = {remap[old]: atoms for old, atoms in self.segment_atoms.items()}
        for parts in self.route_refs.values():
            for refs in parts:
                for ref in refs:
                    ref["segment_id"] = remap[ref["segment_id"]]
        for node in self.nodes:
            for connection in node["connections"]:
                connection["segment_id"] = remap[connection["segment_id"]]
        self.segments.sort(key=lambda segment: segment["id"])
        self.report["geohash_id_collision_groups"] = sum(len(group) > 1 for group in groups.values())

    def define_routes(self):
        definitions = []
        for route in self.routes:
            parts = []
            for source_points, path, refs in zip(route["paths"], route["edge_paths"], self.route_refs[route["id"]]):
                parts.append({"segments": refs, "isolated_point": source_points[0] if source_points and not path else None})
            mode = "ferry" if route["id"] in self.ferry_ids else "shipping" if route["id"] in self.shipping_ids else "land"
            # The mode already records shipping, so the name omits the "Shipping " prefix.
            name = route["name"]
            if mode == "shipping" and name.lstrip().casefold().startswith("shipping "):
                name = name.lstrip()[len("shipping "):].strip()
            definition = {"id": route["id"], "name": name,
                          "source_type": route["source_type"], "mode": mode,
                          "parts": parts}
            for key in ("source_file", "source_track_index"):
                if key in route:
                    definition[key] = route[key]
            definitions.append(definition)
        self.definitions = definitions

    def validate(self):
        segments = {s["id"]: s for s in self.segments}
        assert len(segments) == len(self.segments), "Duplicate segment ids"
        assert len({n["id"] for n in self.nodes}) == len(self.nodes), "Duplicate node ids"
        covered = set()
        same_country_borders = []
        for source, definition in zip(self.routes, self.definitions):
            for path, part in zip(source["edge_paths"], definition["parts"]):
                original_atoms = []
                for eid, direction in path:
                    seq = self.edge_atoms[eid]
                    original_atoms.extend(seq if direction == 1 else [(a, -d) for a, d in reversed(seq)])
                rebuilt_atoms = []
                previous = None
                previous_output = None
                for ref in part["segments"]:
                    segment = segments[ref["segment_id"]]
                    covered.add(segment["id"])
                    output_points = segment["coordinates"]
                    begin, stop = segment["source_core_range"]
                    points = output_points[begin:stop]
                    if ref["direction"] == "reverse":
                        points = list(reversed(points))
                        output_points = list(reversed(output_points))
                    if previous is not None:
                        assert previous == points[0], "Original route geometry is discontinuous"
                    previous = points[-1]
                    if previous_output is not None:
                        assert previous_output == output_points[0], "Connected output route geometry is discontinuous"
                    previous_output = output_points[-1]
                    for a, b in zip(points, points[1:]):
                        key = edge_key(a, b)
                        rebuilt_atoms.append((self.atom_lookup[key], 1 if a == key[0] else -1))
                assert original_atoms == rebuilt_atoms, f"Route reconstruction failed: {source['name']}"
                for first, second in zip(part["segments"], part["segments"][1:]):
                    a, b = segments[first["segment_id"]], segments[second["segment_id"]]
                    begin, stop = a["source_core_range"]
                    endpoint = a["coordinates"][stop - 1 if first["direction"] == "forward" else begin]
                    assert endpoint in self.junctions or self.is_border_point(endpoint), "Split without a border line or route junction"
                    if a["country"] and a["country"] == b["country"] and endpoint not in self.junctions:
                        same_country_borders.append({"route_id": source["id"], "coordinate": endpoint,
                                                     "country": a["country"], "segments": [a["id"], b["id"]]})
        assert covered == set(segments), "Unreferenced output segments"
        assert self.report["max_node_anchor_distance_m"] <= self.tolerance + 1e-6
        for node in self.nodes:
            if node["border_post_id"]:
                assert node["border_post_id"] in self.posts
                if node.get("border_post_match_method") == "country_transition":
                    assert metres(node["coordinate"], self.posts[node["border_post_id"]]["coordinate"]) <= COUNTRY_TRANSITION_POST_TOLERANCE_M + 1e-6
            for connection in node["connections"]:
                segment = segments[connection["segment_id"]]
                assert segment[connection["end"] + "_node"] == node["id"]
                if node["border_post_id"]:
                    p = segment["coordinates"][0 if connection["end"] == "start" else -1]
                    assert metres(p, node["coordinate"]) <= self.tolerance + 1e-6, "Border-post match exceeds tolerance"
        for segment in self.segments:
            countries = segment["countries"]
            if segment["country_status"] == "assigned":
                assert countries == [segment["country"]], "Country list disagrees with the single-country label"
            else:
                assert segment["country"] is None
            if segment["country_status"] == "multi_country":
                assert len(countries) > 1
            if segment["mode"] != "ferry":
                total = sum(e["sampled_length_m"] for e in segment["country_evidence"])
                assert abs(total - segment["length_m"]) < 0.01, "Country samples did not cover the full segment"
        if same_country_borders:
            self.report["warnings"].append(f"{len(same_country_borders)} border crossings have the same country label on both sides. Check border/polygon alignment or tangential touches.")
        self.report.update(segments=len(self.segments), nodes=len(self.nodes),
                           countryless_segments=sum(not s["countries"] for s in self.segments),
                           ferry_segments=sum(s["mode"] == "ferry" for s in self.segments),
                           unassigned_country_segments=sum(s["country_status"] == "unassigned" for s in self.segments),
                           countries=sorted({code for s in self.segments for code in s["countries"]}),
                           route_reconstruction="passed: all original noded edges retained in order; no border-post connectors added",
                           split_validation="passed: interior splits come from database border crossings, nearby post adjustments, or inter-route junctions",
                           border_post_endpoint_validation="passed: matched ends remain on their original track; country-transition posts are within 3 km of their unchanged nodes",
                           country_assignment_validation=f"passed: countries with at least {COUNTRY_MIN_FRACTION:.0%} of sampled full segment length are associated; raw evidence retained",
                           same_country_border_crossings=same_country_borders)
        log("Validated route reconstruction, border/junction split provenance and country-label evidence")

    def segment_pass(self):
        """One full segmentation pass over the current (snapped) geometry."""
        self.reset_build_state()
        self.apply_coordinate_snaps()
        self.index_source()
        self.node_intersections()
        self.cut_boundaries()
        self.match_near_junctions()
        self.make_atoms()
        self.make_segments()
        self.match_posts()
        self.make_nodes()

    def build(self):
        # Endpoint clustering seeds the coordinate snaps; subsequent passes add
        # snaps that dissolve any remaining tiny self-loop (a segment from a
        # node back to itself over less than MIN_INTERSECTION_SEGMENT_M).
        self.cluster_endpoints()
        dissolved = 0
        for _ in range(len(self.routes) + 2):
            self.segment_pass()
            added = self.plan_self_loop_snaps()
            if not added:
                break
            dissolved += added
        remaining = sum(s["start_node"] == s["end_node"]
                        and s["length_m"] < MIN_INTERSECTION_SEGMENT_M
                        for s in self.segments)
        self.report["dissolved_tiny_self_loops"] = dissolved
        self.report["tiny_self_loops_remaining"] = remaining
        log(f"Dissolved {dissolved} tiny self-loop segments (<{MIN_INTERSECTION_SEGMENT_M:g} m); {remaining} irreducible")
        self.assign_segment_ids()
        self.report_short_segments()
        self.preserve_source_geometry()
        self.assign_countries()
        self.match_country_transition_posts()
        self.define_routes()
        self.validate()
        return {"format_version": 4, "nodes": self.nodes, "segments": self.segments,
                "routes": self.definitions, "report": self.report}


def element(parent, tag, text=None, namespace=GPX, **attributes):
    child = ET.SubElement(parent, f"{{{namespace}}}{tag}", {key: str(value) for key, value in attributes.items()})
    if text is not None:
        child.text = str(text)
    return child


def write_outputs(network, output):
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    root = ET.Element(f"{{{GPX}}}gpx", {"version": "1.1", "creator": "Overland Map route segmentation"})
    metadata = element(root, "metadata")
    element(metadata, "name", "Overland Map segmented route network")
    element(metadata, "desc", "Unique segments as tracks; nodes as waypoints; ordered original routes in om:routeNetwork extensions. Countryless sections are retained.")
    for node in network["nodes"]:
        lon, lat = node["coordinate"]
        waypoint = element(root, "wpt", lat=lat, lon=lon)
        element(waypoint, "name", node["id"])
        element(waypoint, "type", "border_post" if node["border_post_id"] else "network_node")
        extension = element(element(waypoint, "extensions"), "node", namespace=OM, id=node["id"], geohash=node["geohash"])
        if node["border_post_id"]:
            extension.set("borderPostId", node["border_post_id"])
        if node.get("border_post_match_method") == "country_transition":
            extension.set("borderPostMatchDistanceM", str(node["border_post_match_distance_m"]))
        for kind in node["kinds"]:
            element(extension, "kind", kind, namespace=OM)
        for border_id in node["border_ids"]:
            element(extension, "border", namespace=OM, id=border_id)
        for p in node["anchors"]:
            element(extension, "anchor", namespace=OM, lon=p[0], lat=p[1])
        for connection in node["connections"]:
            element(extension, "connection", namespace=OM, segment=connection["segment_id"], end=connection["end"])
    for segment in network["segments"]:
        track = element(root, "trk")
        label = segment["country"] or ("Ferry" if segment["mode"] == "ferry" else "Unassigned")
        if segment["countries"]:
            label = "/".join(segment["countries"])
        element(track, "name", f"{label} | {segment['id']}")
        element(track, "desc", f"{label}; {segment['length_m'] / 1000:.3f} km")
        element(track, "type", segment["mode"])
        details = element(element(track, "extensions"), "segment", namespace=OM, id=segment["id"],
                          country=segment["country"] or "", startNode=segment["start_node"], endNode=segment["end_node"],
                          lengthM=round(segment["length_m"], 3), mode=segment["mode"], countryStatus=segment["country_status"],
                          sourceCoreStart=segment["source_core_range"][0], sourceCoreEnd=segment["source_core_range"][1])
        if segment.get("overlanding") is not None:
            details.set("overlanding", str(segment["overlanding"]))
        if segment.get("zone") is not None:
            details.set("zone", str(segment["zone"]))
        for connection in segment["endpoint_connections"]:
            element(details, "endpointConnection", namespace=OM, end=connection["end"],
                    borderPostId=connection["border_post_id"], lengthM=round(connection["length_m"], 3),
                    sourceLon=connection["source_anchor"][0], sourceLat=connection["source_anchor"][1])
        for code in segment["countries"]:
            element(details, "country", namespace=OM, id=code)
        points = element(track, "trkseg")
        for lon, lat in segment["coordinates"]:
            element(points, "trkpt", lat=lat, lon=lon)
    extension = element(element(root, "extensions"), "routeNetwork", namespace=OM,
                        version="1", nodeToleranceM=network["report"]["tolerance_m"])
    for route in network["routes"]:
        attributes = {"id": route["id"], "name": route["name"], "sourceType": route["source_type"], "mode": route["mode"]}
        if "source_file" in route:
            attributes["sourceFile"] = route["source_file"]
        if "source_track_index" in route:
            attributes["sourceTrackIndex"] = route["source_track_index"]
        route_element = element(extension, "route", namespace=OM, **attributes)
        for i, part in enumerate(route["parts"]):
            part_element = element(route_element, "part", namespace=OM, index=i)
            for ref in part["segments"]:
                element(part_element, "segmentRef", namespace=OM, id=ref["segment_id"], direction=ref["direction"])
            if part["isolated_point"]:
                lon, lat = part["isolated_point"]
                element(part_element, "isolatedPoint", namespace=OM, lon=lon, lat=lat)
    ET.indent(root, space="  ")
    ET.ElementTree(root).write(output, encoding="utf-8", xml_declaration=True)
    # Reparse the deliverable and validate reference integrity after serialization.
    parsed = ET.parse(output).getroot()
    ns = {"g": GPX, "om": OM}
    ids = {e.attrib["id"] for e in parsed.findall("g:trk/g:extensions/om:segment", ns)}
    assert len(ids) == len(network["segments"])
    assert len(parsed.findall("g:wpt", ns)) == len(network["nodes"])
    for track, segment in zip(parsed.findall("g:trk", ns), network["segments"]):
        points = [(float(p.attrib["lon"]), float(p.attrib["lat"])) for p in track.findall("g:trkseg/g:trkpt", ns)]
        assert points == segment["coordinates"], "GPX serialization changed segment geometry"
        countries = [c.attrib["id"] for c in track.findall("g:extensions/om:segment/om:country", ns)]
        assert countries == segment["countries"], "GPX serialization changed the country list"
    for ref in parsed.findall("g:extensions/om:routeNetwork/om:route/om:part/om:segmentRef", ns):
        assert ref.attrib["id"] in ids
    output.with_suffix(".json").write_text(json.dumps(network, ensure_ascii=False, separators=(",", ":")) + "\n")
    output.with_suffix(".report.json").write_text(json.dumps(network["report"], ensure_ascii=False, indent=2) + "\n")

    def table(suffix, fields, rows):
        with output.with_suffix(suffix).open("w", newline="") as file:
            writer = csv.writer(file)
            writer.writerow(fields)
            writer.writerows(rows)

    table(".routes.csv", ["route_id", "route_name", "source_file", "source_track_index", "part", "sequence", "segment_id", "direction"],
          ((r["id"], r["name"], r.get("source_file", ""), r.get("source_track_index", ""), p, i, ref["segment_id"], ref["direction"])
           for r in network["routes"] for p, part in enumerate(r["parts"])
           for i, ref in enumerate(part["segments"])))
    table(".nodes.csv", ["node_id", "longitude", "latitude", "geohash", "border_post_id", "segment_id", "end"],
          ((n["id"], *n["coordinate"], n["geohash"], n["border_post_id"] or "", c["segment_id"], c["end"])
           for n in network["nodes"] for c in n["connections"]))
    table(".segments.csv", ["segment_id", "country", "country_status", "countries", "overlanding", "zone", "mode", "start_node", "end_node", "length_m", "points"],
          ((s["id"], s["country"] or "", s["country_status"], "|".join(s["countries"]), s.get("overlanding", ""), s.get("zone", ""), s["mode"], s["start_node"], s["end_node"], round(s["length_m"], 3), len(s["coordinates"]))
           for s in network["segments"]))
    write_short_segments(network, output)
    log(f"Wrote {output} and JSON/CSV review files")


def write_short_segments(network, output):
    """Write just the short (<1 km) and tiny (<10 m) segments to a companion GPX.

    The file lands next to the main output as ``<output>-short.gpx``. Each short
    segment becomes a track, with the responsible cause recorded in the segment
    extension, and the nodes at its ends become waypoints so the location opens
    directly in a GPX viewer. Tiny segments are marked so they stand out.
    """
    output = Path(output)
    short = network["report"].get("short_segments", [])
    tiny_ids = {entry["segment_id"] for entry in network["report"].get("tiny_segments", [])}
    short_path = output.with_name(output.stem + "-short" + output.suffix)

    segments_by_id = {segment["id"]: segment for segment in network["segments"]}
    nodes_by_id = {node["id"]: node for node in network["nodes"]}
    causes_by_id = {entry["segment_id"]: entry for entry in short}

    root = ET.Element(f"{{{GPX}}}gpx", {"version": "1.1", "creator": "Overland Map route segmentation (short segments)"})
    metadata = element(root, "metadata")
    element(metadata, "name", "Overland Map short and tiny segments")
    element(metadata, "desc", f"Segments shorter than {network['report'].get('short_segment_limit_m', SHORT_SEGMENT_LIMIT_M):g} m "
                              f"(tiny = shorter than {network['report'].get('tiny_segment_limit_m', MIN_INTERSECTION_SEGMENT_M):g} m). "
                              "One track per segment; endpoint nodes as waypoints. Review for input geometry fixes.")

    emitted_nodes = set()
    for entry in short:
        segment = segments_by_id.get(entry["segment_id"])
        if segment is None:
            continue
        for node_id in (segment["start_node"], segment["end_node"]):
            node = nodes_by_id.get(node_id)
            if node is None or node_id in emitted_nodes:
                continue
            emitted_nodes.add(node_id)
            lon, lat = node["coordinate"]
            waypoint = element(root, "wpt", lat=lat, lon=lon)
            element(waypoint, "name", node_id)
            element(waypoint, "type", "border_post" if node["border_post_id"] else "network_node")

    for entry in short:
        segment = segments_by_id.get(entry["segment_id"])
        if segment is None:
            continue
        tiny = entry["segment_id"] in tiny_ids
        track = element(root, "trk")
        flag = "TINY" if tiny else "SHORT"
        label = "/".join(segment["countries"]) or segment["country"] or ("Ferry" if segment["mode"] == "ferry" else "Unassigned")
        element(track, "name", f"{flag} {segment['length_m']:.3f} m | {label} | {segment['id']}")
        element(track, "desc", f"{flag}; {segment['length_m']:.3f} m; " + describe_short_causes(entry))
        element(track, "type", segment["mode"])
        details = element(element(track, "extensions"), "segment", namespace=OM, id=segment["id"],
                          lengthM=round(segment["length_m"], 3), mode=segment["mode"],
                          startNode=segment["start_node"], endNode=segment["end_node"],
                          tiny=str(tiny).lower(), isolatedPoint=str(entry["point"]).lower())
        for end in ("start", "end"):
            for cause in entry[end]["causes"]:
                element(details, "cause", NetworkBuilder.format_cause(cause), namespace=OM, end=end)
        points = element(track, "trkseg")
        for lon, lat in segment["coordinates"]:
            element(points, "trkpt", lat=lat, lon=lon)

    ET.indent(root, space="  ")
    ET.ElementTree(root).write(short_path, encoding="utf-8", xml_declaration=True)
    log(f"Wrote {short_path}: {len(short)} short segments ({len(tiny_ids)} tiny)")


def describe_short_causes(entry):
    parts = []
    for end in ("start", "end"):
        labels = ", ".join(NetworkBuilder.format_cause(cause) for cause in entry[end]["causes"])
        parts.append(f"{end}: {labels}")
    return "; ".join(parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", action="append", nargs="+", metavar="GPX", help="One or more GPX files; may be repeated (default: tracks.GPX)")
    parser.add_argument("--output", default="tracks-segmented.gpx")
    parser.add_argument("--countries", default="countries-10m.geojson",
                        help="Country polygons with ADM0_A3 identifiers (default: countries-10m.geojson)")
    parser.add_argument("--country-statuses", default="public/data/countries.json", help="Country data containing numeric overlanding statuses")
    parser.add_argument("--zones", default="public/data/zones.geojson", help="Restricted zone polygons with document IDs (default: public/data/zones.geojson)")
    parser.add_argument("--borders", default="international_borders.geojson",
                        help="International border ways (default: international_borders.geojson)")
    parser.add_argument("--border-posts", default="public/data/border-posts.geojson")
    parser.add_argument("--tolerance", type=float, default=1000)
    parser.add_argument("--firestore-project", help="Firebase project holding the `segment` collection whose attributes are merged "
                        "into the segments (default: from FIREBASE_SERVICE_ACCOUNT_KEY or NEXT_PUBLIC_FIREBASE_PROJECT_ID)")
    parser.add_argument("--skip-firestore", action="store_true", help="Do not read segment attributes from Firestore")
    args = parser.parse_args()
    inputs = [path for group in args.input for path in group] if args.input else ["tracks.GPX"]
    if not 0 <= args.tolerance <= 1000:
        parser.error("--tolerance must be between 0 and 1000 metres")
    if any(Path(path).resolve() == Path(args.output).resolve() for path in inputs):
        parser.error("Output must differ from every input")
    start = time.monotonic()
    # Read Firestore first so a missing credential fails now rather than after the segmentation.
    attribute_documents = None
    if not args.skip_firestore:
        from segment_attributes import fetch_segment_documents
        try:
            attribute_documents = fetch_segment_documents(args.firestore_project)
        except RuntimeError as error:
            parser.error(str(error))
    country_statuses = load_country_statuses(args.country_statuses)
    zone_path = Path(args.zones)
    zone_features = features(zone_path) if zone_path.exists() or args.zones != "public/data/zones.geojson" else []
    network = NetworkBuilder(load_gpx_files(inputs), features(args.countries), features(args.borders),
                             features(args.border_posts), args.tolerance,
                             zone_features=zone_features, country_statuses=country_statuses).build()

    def source(path):
        return {"path": str(path), "sha256": hashlib.sha256(Path(path).read_bytes()).hexdigest()}

    # The segment IDs exist only now, so the hand-maintained attributes are merged in after the build.
    if attribute_documents is not None:
        from segment_attributes import apply_segment_attributes
        apply_segment_attributes(network, attribute_documents)
    else:
        network["report"]["segment_attributes"] = {"skipped": True}
    gpx_sources = [source(path) for path in inputs]
    network["report"]["sources"] = {"gpx": gpx_sources[0], "gpx_inputs": gpx_sources,
                                    "countries": source(args.countries), "borders": source(args.borders),
                                    "border_posts": source(args.border_posts), "country_statuses": source(args.country_statuses),
                                    **(({"zones": source(args.zones)}) if zone_path.exists() else {})}
    network["report"]["processing_seconds"] = round(time.monotonic() - start, 2)
    write_outputs(network, args.output)


if __name__ == "__main__":
    main()
