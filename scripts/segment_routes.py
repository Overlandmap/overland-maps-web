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
    def __init__(self, routes, country_features, border_features, post_features, tolerance=1000):
        self.routes = routes
        self.tolerance = tolerance
        self.ferry_ids = {r["id"] for r in routes if r["name"].lstrip().casefold().startswith("ferry")}
        self.countries = []
        for feature in country_features:
            code = feature.get("properties", {}).get("ADM0_A3")
            if not isinstance(code, str) or not code.strip():
                raise ValueError("Country feature must have a non-empty ADM0_A3 identifier")
            geom = shapely.make_valid(shape(feature["geometry"]))
            self.countries.append((code, geom))
        self.countries.sort(key=lambda item: (item[1].area, item[0]))
        self.country_tree = STRtree([g for _, g in self.countries])
        self.border_features = border_features
        self.posts = {str(f["properties"]["id"]): {
            "id": str(f["properties"]["id"]), "name": f["properties"].get("name", ""),
            "coordinate": coordinate(f["geometry"]["coordinates"]),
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
        self.post_borders = defaultdict(set)
        for bid, ids in self.border_posts.items():
            for post_id in ids:
                self.post_borders[post_id].add(bid)
        self.edges = []
        self.edge_lookup = {}
        self.owners = []
        self.incident = defaultdict(set)
        self.cuts = defaultdict(dict)
        self.events = defaultdict(set)
        self.post_matches = defaultdict(set)
        self.near_pairs = set()
        self.forced = set()
        self.report = {"tolerance_m": tolerance, "split_method": "database_border_lines_and_inter_route_junctions",
                       "country_sampling_max_step_m": 1000, "country_min_segment_fraction": COUNTRY_MIN_FRACTION,
                       "warnings": []}

    def index_source(self):
        original_edges = 0
        for route in self.routes:
            route["edge_paths"] = []
            for path in route["paths"]:
                self.forced.update(path[:1] + path[-1:])
                ordered = []
                for a, b in zip(path, path[1:]):
                    if a == b:
                        continue
                    original_edges += 1
                    key = edge_key(a, b)
                    if key not in self.edge_lookup:
                        eid = len(self.edges)
                        self.edge_lookup[key] = eid
                        self.edges.append(key)
                        self.owners.append(set())
                        self.incident[a].add(eid)
                        self.incident[b].add(eid)
                    eid = self.edge_lookup[key]
                    self.owners[eid].add(route["id"])
                    direction = 1 if key[0] == a else -1
                    ordered.append((eid, direction))
                route["edge_paths"].append(ordered)
        if not self.edges:
            raise ValueError("The GPX has no nonzero track edges")
        self.lines = np.array([LineString(edge) for edge in self.edges], dtype=object)
        self.tree = STRtree(self.lines)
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

    def node_intersections(self):
        count = 0
        for start in range(0, len(self.lines), 20000):
            local, other = self.tree.query(self.lines[start:start + 20000], predicate="intersects")
            first = local + start
            mask = first < other
            first, other = first[mask], other[mask]
            # A track crossing or retracing itself must remain one ordered path.
            # Ferry interiors are connections, not junctions at sea.
            mask = np.array([bool(self.owners[i] - self.ferry_ids)
                             and bool(self.owners[j] - self.ferry_ids)
                             and len((self.owners[i] | self.owners[j]) - self.ferry_ids) > 1
                             for i, j in zip(first, other)], dtype=bool)
            first, other = first[mask], other[mask]
            intersections = shapely.intersection(self.lines[first], self.lines[other])
            for i, j, geometry in zip(first, other, intersections):
                for p in intersection_points(geometry):
                    # Shared sampled vertices are already noded by edge keys.
                    inserted = p not in self.edges[i] or p not in self.edges[j]
                    event = "intersection" if inserted else None
                    self.add_cut(int(i), p, event)
                    self.add_cut(int(j), p, event)
                    count += int(inserted)
        self.report["intersection_cut_events"] = count
        log(f"Noded route crossings ({count:,} cut events)")

    def cut_boundaries(self):
        boundaries = defaultdict(set)
        for feature in self.border_features:
            border_id = str(feature["properties"]["id"])
            for line in line_parts(shape(feature["geometry"])):
                points = [coordinate(p) for p in line.coords]
                for a, b in zip(points, points[1:]):
                    if a != b:
                        boundaries[edge_key(a, b)].add("border:" + border_id)
        keys = list(boundaries)
        tree = STRtree([LineString(key) for key in keys])
        crossed = set()
        crossings = set()
        for start in range(0, len(self.lines), 20000):
            local, other = tree.query(self.lines[start:start + 20000], predicate="intersects")
            first = local + start
            intersections = shapely.intersection(self.lines[first], tree.geometries[other])
            for eid, boundary_id, geometry in zip(first, other, intersections):
                for p in intersection_points(geometry):
                    for tag in boundaries[keys[boundary_id]]:
                        border_id = tag.split(":", 1)[1]
                        crossings.add((int(eid), p, border_id))
                        crossed.add(border_id)
        # A coarse border line can be kilometres from its own border post.
        # Associate crossings by border id, while applying the tolerance to
        # post-to-track distance. Move an existing crossing, never create an
        # arbitrary extra crossing just because a track passes near a post.
        nearest = {}
        relocations = []
        for eid, p, border_id in sorted(crossings):
            options = []
            for post_id in sorted(self.border_posts[border_id]):
                post = self.posts[post_id]["coordinate"]
                for owner in sorted(self.owners[eid]):
                    key = (post_id, owner)
                    if key not in nearest:
                        candidates = []
                        for target in self.tree.query(near_box(post, self.tolerance)):
                            if owner not in self.owners[target]:
                                continue
                            distance, _, q = nearest_fraction(post, *self.edges[target])
                            if distance <= self.tolerance + 1e-6:
                                candidates.append((distance, int(target), q))
                        nearest[key] = min(candidates) if candidates else None
                    match = nearest[key]
                    if match:
                        distance, target, q = match
                        options.append((metres(p, q), distance, post_id, target, q))
            if options:
                shift, distance, post_id, target, q = min(options)
                q = self.add_cut(target, q, "border:" + border_id)
                self.post_matches[q].add(post_id)
                self.events[q].add("border_post")
                relocations.append({"border_id": border_id, "border_post_id": post_id,
                                    "post_association": "border_record" if post_id in self.explicit_border_posts[border_id] else "same_country_pair",
                                    "original_crossing": p, "track_anchor": q,
                                    "post_to_track_m": round(distance, 3),
                                    "crossing_shift_m": round(shift, 3)})
            else:
                self.add_cut(eid, p, "border:" + border_id)
        self.report["border_post_crossing_relocations"] = relocations
        self.report["intersected_border_ids"] = sorted(crossed)
        log(f"Intersected {len(crossed)} database border lines; country polygons do not create cuts")
        log(f"Matched {len(relocations)} border crossing events to posts within {self.tolerance:g} m of the track")

    def closest_components(self, p):
        nearby = {}
        for eid in self.tree.query(near_box(p, self.tolerance)):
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
        seeds = {p for p, edges in self.incident.items()
                 if len(edges) != 2 and len(set().union(*(self.owners[e] for e in edges))) > 1} | self.forced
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
                if not any((self.owners[e] - self.ferry_ids) - owners for e in component):
                    continue
                if q == p:
                    continue
                q = self.add_cut(eid, q, "near_junction")
                self.events[p].add("near_junction")
                self.near_pairs.add((p, q))
                matches += 1
        self.report["near_junction_matches"] = matches
        log(f"Matched {matches} nearby junctions within {self.tolerance:g} m")

    def match_posts(self):
        # Only name existing nodes. A nearby post is never a reason to split.
        ids = sorted(self.posts)
        tree = STRtree([Point(self.posts[i]["coordinate"]) for i in ids])
        for p in sorted(self.vertices):
            for i in tree.query(near_box(p, self.tolerance)):
                post_id = ids[i]
                if metres(p, self.posts[post_id]["coordinate"]) <= self.tolerance + 1e-6:
                    self.post_matches[p].add(post_id)
                    self.events[p].add("border_post")
        self.report["matched_border_posts"] = len(set().union(*self.post_matches.values())) if self.post_matches else 0
        log(f"Matched {self.report['matched_border_posts']} existing border posts")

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

    def make_segments(self):
        # Junctions depend on different routes' continuations, not geometric
        # degree: one track may cross itself or travel the same edge repeatedly.
        visits = defaultdict(lambda: defaultdict(set))
        for route in self.routes:
            route["atomic_paths"] = [self.atomic_path(p) for p in route["edge_paths"]]
            for ordered in route["atomic_paths"]:
                points = self.path_points(ordered)
                indices = [0, len(points) - 1] if route["id"] in self.ferry_ids and points else range(len(points))
                for i in indices:
                    neighbors = [points[j] for j in (i - 1, i + 1) if 0 <= j < len(points)]
                    visits[points[i]][route["id"]].add(tuple(sorted(neighbors)))
        self.junctions = {p for p, owners in visits.items()
                          if len(owners) > 1 and len({frozenset(v) for v in owners.values()}) > 1}
        self.junctions.update(p for pair in self.near_pairs for p in pair)
        for p in self.junctions:
            self.events[p].add("intersection")
        segments = {}
        self.segment_atoms, self.route_refs, self.vertices = {}, {}, set()
        for route in self.routes:
            parts = []
            for ordered in route["atomic_paths"]:
                refs = []
                points = self.path_points(ordered)
                start = 0
                mode = "ferry" if route["id"] in self.ferry_ids else "land"
                for end in range(1, len(ordered) + 1):
                    if end < len(ordered) and (mode == "ferry" or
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
        self.report["inter_route_junctions"] = len(self.junctions)
        log(f"Assembled {len(self.segments):,} border/junction segments before assigning countries")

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
        self.atom_country_evidence = evidence
        multi_country = []
        ignored_memberships = 0
        for segment in self.segments:
            totals = defaultdict(float)
            if segment["mode"] != "ferry":
                for aid, _ in self.segment_atoms[segment["id"]]:
                    for code, weight in evidence[aid].items():
                        totals[code] += weight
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
            else:
                status = "unassigned"
            segment["country_status"] = status
        self.report["multi_country_segments"] = multi_country
        self.report["ignored_country_memberships"] = ignored_memberships
        self.report["overlapping_country_samples"] = overlapping
        self.report["country_samples"] = len(samples)
        if overlapping:
            self.report["warnings"].append("Overlapping polygons at country samples: the smallest-area polygon wins, then country id.")
        log(f"Assigned country lists using polygon point samples; {len(multi_country)} multi-country segments")

    def make_nodes(self):
        points = sorted(self.vertices)
        tree = STRtree([Point(p) for p in points])
        unassigned = set(range(len(points)))
        self.node_for_vertex, self.nodes = {}, []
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
            if members:
                groups.append((post_id, anchor, members))
                unassigned.difference_update(members)
        index = {p: i for i, p in enumerate(points)}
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
            self.nodes.append({"id": node_id, "coordinate": anchor,
                               "border_post_id": post_id, "border_ids": sorted(border_ids),
                               "kinds": sorted(kinds or {"cycle_anchor"}), "anchors": anchors,
                               "connections": []})
        nodes_by_id = {n["id"]: n for n in self.nodes}
        for segment in self.segments:
            for end, p in [("start", segment["coordinates"][0]), ("end", segment["coordinates"][-1])]:
                node_id = self.node_for_vertex[p]
                segment[end + "_node"] = node_id
                nodes_by_id[node_id]["connections"].append({"segment_id": segment["id"], "end": end})
        self.nodes.sort(key=lambda n: n["id"])
        self.report["matched_border_posts"] = sum(n["border_post_id"] is not None for n in self.nodes)
        self.report["max_node_anchor_distance_m"] = max(metres(n["coordinate"], p) for n in self.nodes for p in n["anchors"])
        unresolved = [(p, q) for p, q in sorted(self.near_pairs)
                      if self.node_for_vertex[p] != self.node_for_vertex[q]]
        self.report["ambiguous_near_junctions"] = [{"first_anchor": p, "second_anchor": q} for p, q in unresolved]
        if unresolved:
            self.report["warnings"].append(f"{len(unresolved)} nearby junction matches could not share a node without conflicting with other node matches.")
        log(f"Built {len(self.nodes):,} nodes, reusing {sum(n['border_post_id'] is not None for n in self.nodes)} border-post ids")

    def connect_border_posts(self):
        """Extend segment ends to matched post coordinates, preserving each core."""
        nodes = {n["id"]: n for n in self.nodes}
        adjustments = []
        for segment in self.segments:
            points = segment["coordinates"]
            core_size, offset = len(points), 0
            links = []
            for end in ("start", "end"):
                node = nodes[segment[end + "_node"]]
                p = points[0 if end == "start" else -1]
                target = node["coordinate"]
                if not node["border_post_id"] or p == target:
                    continue
                distance = metres(p, target)
                assert distance <= self.tolerance + 1e-6
                if end == "start":
                    points = [target] + points
                    offset = 1
                else:
                    points = points + [target]
                connection = {"end": end, "border_post_id": node["border_post_id"],
                              "source_anchor": p, "post_coordinate": target,
                              "length_m": distance}
                links.append(connection)
                adjustments.append({"segment_id": segment["id"], **connection})
                if target not in node["anchors"]:
                    node["anchors"].append(target)
            segment["coordinates"] = points
            segment["source_core_range"] = [offset, offset + core_size]
            segment["endpoint_connections"] = links
            segment["source_length_m"] = segment["length_m"]
            segment["length_m"] += sum(link["length_m"] for link in links)
            ordered = []
            for a, b in zip(points, points[1:]):
                key = edge_key(a, b)
                if key not in self.atom_lookup:
                    self.atom_lookup[key] = len(self.atoms)
                    self.atoms.append(key)
                ordered.append((self.atom_lookup[key], 1 if a == key[0] else -1))
            self.segment_atoms[segment["id"]] = ordered
            segment["atom_count"] = len(ordered)
        self.report["border_post_endpoint_connections"] = adjustments
        log(f"Connected {len(adjustments)} segment ends to exact border-post coordinates")

    def define_routes(self):
        definitions = []
        for route in self.routes:
            parts = []
            for source_points, path, refs in zip(route["paths"], route["edge_paths"], self.route_refs[route["id"]]):
                parts.append({"segments": refs, "isolated_point": source_points[0] if source_points and not path else None})
            definition = {"id": route["id"], "name": route["name"],
                          "source_type": route["source_type"], "mode": "ferry" if route["id"] in self.ferry_ids else "land",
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
                assert node["id"] in self.posts
            for connection in node["connections"]:
                segment = segments[connection["segment_id"]]
                assert segment[connection["end"] + "_node"] == node["id"]
                if node["border_post_id"]:
                    p = segment["coordinates"][0 if connection["end"] == "start" else -1]
                    assert p == node["coordinate"], "Segment does not end at its matched border post"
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
                           route_reconstruction="passed: all original noded edges retained in order; only recorded border-post endpoint connections added",
                           split_validation="passed: interior splits come from database border lines, recorded post relocations, or inter-route junctions",
                           border_post_endpoint_validation="passed: every matched segment end equals its border-post coordinate",
                           country_assignment_validation=f"passed: countries with at least {COUNTRY_MIN_FRACTION:.0%} of sampled full segment length are associated; raw evidence retained",
                           same_country_border_crossings=same_country_borders)
        log("Validated route reconstruction, border/junction split provenance and country-label evidence")

    def build(self):
        self.index_source()
        self.node_intersections()
        self.cut_boundaries()
        self.match_near_junctions()
        self.make_atoms()
        self.make_segments()
        self.match_posts()
        self.make_nodes()
        self.connect_border_posts()
        self.assign_countries()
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
    root = ET.Element(f"{{{GPX}}}gpx", {"version": "1.1", "creator": "Overland Maps route segmentation"})
    metadata = element(root, "metadata")
    element(metadata, "name", "Overland Maps segmented route network")
    element(metadata, "desc", "Unique segments as tracks; nodes as waypoints; ordered original routes in om:routeNetwork extensions. Countryless sections are retained.")
    for node in network["nodes"]:
        lon, lat = node["coordinate"]
        waypoint = element(root, "wpt", lat=lat, lon=lon)
        element(waypoint, "name", node["id"])
        element(waypoint, "type", "border_post" if node["border_post_id"] else "network_node")
        extension = element(element(waypoint, "extensions"), "node", namespace=OM, id=node["id"])
        if node["border_post_id"]:
            extension.set("borderPostId", node["border_post_id"])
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
    table(".nodes.csv", ["node_id", "longitude", "latitude", "border_post_id", "segment_id", "end"],
          ((n["id"], *n["coordinate"], n["border_post_id"] or "", c["segment_id"], c["end"])
           for n in network["nodes"] for c in n["connections"]))
    table(".segments.csv", ["segment_id", "country", "country_status", "countries", "mode", "start_node", "end_node", "length_m", "points"],
          ((s["id"], s["country"] or "", s["country_status"], "|".join(s["countries"]), s["mode"], s["start_node"], s["end_node"], round(s["length_m"], 3), len(s["coordinates"]))
           for s in network["segments"]))
    log(f"Wrote {output} and JSON/CSV review files")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", action="append", nargs="+", metavar="GPX", help="One or more GPX files; may be repeated (default: tracks.GPX)")
    parser.add_argument("--output", default="tracks-segmented.gpx")
    parser.add_argument("--countries", default="countries-10m.geojson",
                        help="Country polygons with ADM0_A3 identifiers (default: countries-10m.geojson)")
    parser.add_argument("--borders", default="public/data/borders.geojson")
    parser.add_argument("--border-posts", default="public/data/border-posts.geojson")
    parser.add_argument("--tolerance", type=float, default=1000)
    args = parser.parse_args()
    inputs = [path for group in args.input for path in group] if args.input else ["tracks.GPX"]
    if not 0 <= args.tolerance <= 1000:
        parser.error("--tolerance must be between 0 and 1000 metres")
    if any(Path(path).resolve() == Path(args.output).resolve() for path in inputs):
        parser.error("Output must differ from every input")
    start = time.monotonic()
    network = NetworkBuilder(load_gpx_files(inputs), features(args.countries), features(args.borders),
                             features(args.border_posts), args.tolerance).build()
    def source(path):
        return {"path": str(path), "sha256": hashlib.sha256(Path(path).read_bytes()).hexdigest()}

    gpx_sources = [source(path) for path in inputs]
    network["report"]["sources"] = {"gpx": gpx_sources[0], "gpx_inputs": gpx_sources,
                                    "countries": source(args.countries), "borders": source(args.borders),
                                    "border_posts": source(args.border_posts)}
    network["report"]["processing_seconds"] = round(time.monotonic() - start, 2)
    write_outputs(network, args.output)


if __name__ == "__main__":
    main()
