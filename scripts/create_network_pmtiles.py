#!/usr/bin/env python3
"""Create a two-layer PMTiles archive from a segmented route-network JSON.

Country memberships are recalculated from the selected country polygons using
the segmenter's sampling and threshold. Linked border-post records supply
border-post details on node features; ferry ports use cached OpenStreetMap lookups.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from network_tile_enrichment import ENDPOINT_COUNTRY_MODES, track_references, ferry_country_codes, lookup_port_cities, ferry_name, reverse_geocode_ports, mapbox_geocode_ports, ferry_terminal_hints, short_ferry_endpoint_nodes, segment_port_segments
from network_geohash import geohash
from segment_attributes import segment_attribute_values
from network_country_status import load_country_statuses, overlanding_status


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_feature_collection(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("type") != "FeatureCollection" or not isinstance(data.get("features"), list):
        raise ValueError(f"Expected a GeoJSON FeatureCollection: {path}")
    return data["features"]


def load_network(path):
    path = Path(path)
    with path.open('r', encoding='utf-8-sig') as handle:
        prefix = handle.read(256).lstrip()
        if prefix.startswith('<'):
            companion = path.with_suffix('.json')
            raise ValueError(
                f"{path} is GPX/XML; this exporter requires segmented network JSON. "
                f"Use --input {companion} (the JSON produced alongside the GPX)."
            )
        handle.seek(0)
        try:
            return json.load(handle)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid segmented network JSON in {path}: {exc.msg} at line {exc.lineno}, column {exc.colno}") from exc


def reclassify_countries(network, country_path):
    # Reuse the segmenter's exact country sampling and 10% association rule.
    # Original segment and node geometry is not modified.
    from segment_routes import NetworkBuilder, coordinate, edge_key

    builder = NetworkBuilder([], load_feature_collection(country_path), [], [])
    builder.segments = network["segments"]
    builder.atoms = []
    builder.segment_atoms = {}
    lookup = {}
    old_countries = {segment["id"]: tuple(segment.get("countries", [])) for segment in builder.segments}
    for segment in builder.segments:
        ordered = []
        if segment.get("mode") != "ferry":
            coords = [coordinate(point) for point in segment["coordinates"]]
            for a, b in zip(coords, coords[1:]):
                if a == b:
                    continue
                key = edge_key(a, b)
                if key not in lookup:
                    lookup[key] = len(builder.atoms)
                    builder.atoms.append(key)
                ordered.append((lookup[key], 1 if a == key[0] else -1))
        builder.segment_atoms[segment["id"]] = ordered
    builder.assign_countries()
    return {
        "minimum_segment_fraction": builder.report["country_min_segment_fraction"],
        "maximum_sample_step_m": builder.report["country_sampling_max_step_m"],
        "sample_count": builder.report["country_samples"],
        "overlapping_polygon_samples": builder.report["overlapping_country_samples"],
        "changed_segment_count": sum(old_countries[s["id"]] != tuple(s["countries"]) for s in builder.segments),
        "warnings": builder.report["warnings"],
    }


def rounded_km(metres):
    if not isinstance(metres, (int, float)) or not math.isfinite(metres) or metres < 0:
        raise ValueError(f"Invalid segment length: {metres}")
    return math.floor(metres / 1000 + 0.5)


def track_lengths_km(network):
    """Sum every traversal across all track parts before rounding to kilometres."""
    segments = {segment["id"]: segment for segment in network["segments"]}
    lengths = {}
    for route in network.get("routes", []):
        total = 0.0
        for part in route.get("parts", []):
            for entry in part.get("segments", []):
                segment_id = entry["segment_id"]
                if segment_id not in segments:
                    raise ValueError(f"Track {route['id']} references missing segment {segment_id}")
                length = segments[segment_id]["length_m"]
                rounded_km(length)  # Validate even when the total is otherwise finite.
                total += length
        lengths[route["id"]] = rounded_km(total)
    return lengths


def build_track_index(segments, references, track_lengths=None):
    """Index original coordinates, including segments too small at lower zooms."""
    tracks = {}
    for segment in segments:
        coords = segment["coordinates"]
        bounds = [min(p[0] for p in coords), min(p[1] for p in coords),
                  max(p[0] for p in coords), max(p[1] for p in coords)]
        for ref in references[segment["id"]]:
            item = tracks.setdefault(ref["track_id"], {"name": ref["track_name"], "segment_ids": [], "bbox": bounds[:]})
            if segment["id"] not in item["segment_ids"]:
                item["segment_ids"].append(segment["id"])
            item["bbox"] = [min(item["bbox"][0], bounds[0]), min(item["bbox"][1], bounds[1]),
                            max(item["bbox"][2], bounds[2]), max(item["bbox"][3], bounds[3])]
    if track_lengths is not None:
        for track_id, item in tracks.items():
            item["length_km"] = track_lengths[track_id]
    return {"version": 1, "bounds_source": "input segment coordinates", "tracks": tracks}


def projected_cells(coordinates, max_zoom):
    """Return tile-grid coordinates at max zoom using floor and round rules."""
    scale = 2 ** min(max_zoom + 12, 32)
    floors, rounds = set(), set()
    for point in coordinates:
        if len(point) < 2:
            raise ValueError("Segment coordinate must have longitude and latitude")
        lon, lat = point[:2]
        if (not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (lon, lat))
                or not -180 <= lon <= 180 or not -85.05112878 <= lat <= 85.05112878):
            raise ValueError(f"Coordinate outside the Web Mercator range: {point}")
        phi = math.radians(lat)
        x = (lon + 180) / 360 * scale
        y = (1 - math.log(math.tan(phi) + 1 / math.cos(phi)) / math.pi) / 2 * scale
        if len(floors) < 2:
            floors.add((math.floor(x), math.floor(y)))
        if len(rounds) < 2:
            rounds.add((round(x), round(y)))
    return floors, rounds


def segment_feature(segment, max_zoom=14, references=None, ferry_countries=None, track_lengths=None, country_statuses=None):
    countries = segment.get("countries", [])
    if not isinstance(countries, list) or not all(isinstance(c, str) and c for c in countries):
        raise ValueError(f"Invalid country list on segment {segment.get('id')}")
    refs = (references or {}).get(segment["id"], [])
    if references is not None and not refs:
        raise ValueError(f"No track references for segment {segment['id']}")
    if segment.get("mode") in ENDPOINT_COUNTRY_MODES and ferry_countries is not None:
        countries = ferry_countries[segment["id"]]
    track_name = refs[0]["track_name"] if refs else ""
    # Track names no longer carry the "Shipping " prefix; the segment mode records shipping.
    shipping = segment.get("mode") == "shipping"
    mode = "shipping" if shipping else segment.get("mode", "land")
    coordinates = segment["coordinates"]
    if len(coordinates) < 2:
        raise ValueError(f"Segment {segment['id']} needs at least two points")
    floors, rounds = projected_cells(coordinates, max_zoom)
    as_point = len(floors) == 1 or len(rounds) == 1
    properties = {
        "id": segment["id"], "countries": ",".join(countries), "country_count": len(countries),
        "mode": mode, "length_m": round(segment["length_m"], 3),
        "segment_length_km": rounded_km(segment["length_m"]),
        "start_node": segment["start_node"], "end_node": segment["end_node"],
        "representation": "point" if as_point else "line",
    }
    status = overlanding_status(countries, country_statuses or {})
    if status is not None:
        properties["overlanding"] = status
    if refs:
        if track_lengths is not None:
            properties["track_length_km"] = track_lengths[refs[0]["track_id"]]
        properties["name"] = ferry_name(track_name) if mode == "ferry" else track_name
        if segment.get("mode") != "ferry":
            properties["index"] = refs[0]["index"]
        properties["tracks"] = json.dumps(refs, ensure_ascii=False, separators=(",", ":"))
    if mode in ENDPOINT_COUNTRY_MODES and segment.get("length_m", 0) > 1000:
        for port in ("port1", "port2"):
            if segment.get(port):
                properties[port] = segment[port]
    if len(countries) == 1:
        properties["country_code"] = countries[0]
    for i, code in enumerate(countries, 1):
        properties[f"country_{i}"] = code
    # Hand-maintained attributes; only values that exist are written, so most features gain nothing.
    properties.update(segment_attribute_values(segment))
    geometry = ({"type": "Point", "coordinates": coordinates[len(coordinates) // 2]} if as_point
                else {"type": "LineString", "coordinates": coordinates})
    return {"type": "Feature", "properties": properties, "geometry": geometry}


def add_segment_port_names(segments, port_names):
    """Attach the reverse-geocoded names of qualifying segment endpoints."""
    qualifying = {segment["id"] for segment in segment_port_segments(segments)}
    for segment in segments:
        segment.pop("port1", None)
        segment.pop("port2", None)
        if segment["id"] not in qualifying:
            continue
        segment["port1"] = port_names[segment["start_node"]]["name"]
        segment["port2"] = port_names[segment["end_node"]]["name"]


def node_feature(node, posts, port_cities=None):
    coords = node["coordinate"]
    if (len(coords) != 2 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in coords)
            or not -180 <= coords[0] <= 180 or not -85.05112878 <= coords[1] <= 85.05112878):
        raise ValueError(f"Invalid coordinate on node {node.get('id')}")
    properties = {"id": node["id"], "geohash": node.get("geohash") or geohash(coords)}
    post_id = node.get("border_post_id")
    if post_id:
        post = posts[post_id]
        properties.update(type="border_post", border_post=post_id)
        if post.get("name") is not None:
            properties["name"] = post["name"]
        if post.get("is_open") is not None:
            properties["is_open"] = post["is_open"]
    elif port_cities and node["id"] in port_cities:
        properties.update(type="port", name=port_cities[node["id"]]["name"])
    else:
        return None
    return {"type": "Feature", "properties": properties,
            "geometry": {"type": "Point", "coordinates": coords}}


def write_ndjson(path, features):
    with Path(path).open("w", encoding="utf-8") as handle:
        for feature in features:
            handle.write(json.dumps(feature, ensure_ascii=False, separators=(",", ":"), allow_nan=False))
            handle.write("\n")


def write_geometry_records(path, segments):
    """Write separately addressable geometry records and their byte offsets."""
    index = {}
    digest = hashlib.sha256()
    with Path(path).open("wb") as handle:
        for segment in segments:
            record = {"id": segment["id"], "legacy_id": segment.get("legacy_id"), "coordinates": segment["coordinates"]}
            encoded = (json.dumps(record, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
            index[segment["id"]] = {"geometry_offset": handle.tell(), "geometry_length": len(encoded)}
            handle.write(encoded)
            digest.update(encoded)
    return index, digest.hexdigest()


def build_archive(network_path, country_path, posts_path, output_path, min_zoom=0, max_zoom=14, force=False,
                  port_cache="port-city-cache.json", overpass_url="https://overpass-api.de/api/interpreter", geocoder="overpass",
                  country_status_path="public/data/countries.json",
                  segment_port_cache="port-segment-nominatim-cache.json"):
    network_path, country_path, posts_path, output_path = map(Path, (network_path, country_path, posts_path, output_path))
    if output_path.suffix.lower() != ".pmtiles":
        raise ValueError("Output filename must end in .pmtiles")
    if not 0 <= min_zoom <= max_zoom <= 22:
        raise ValueError("Zoom levels must satisfy 0 <= min <= max <= 22")
    input_paths = {network_path.resolve(), country_path.resolve(), posts_path.resolve(), Path(country_status_path).resolve()}
    if output_path.resolve() in input_paths:
        raise ValueError("Output must differ from each input")
    report_path = Path(str(output_path) + ".report.json")
    index_path = Path(str(output_path) + ".tracks.json")
    graph_path = Path(str(output_path) + ".graph.json")
    geometry_path = Path(str(output_path) + ".geometry")
    if any(path.resolve() in input_paths for path in (report_path, index_path, graph_path, geometry_path)):
        raise ValueError("Output report must differ from each input")
    if not force and (output_path.exists() or report_path.exists() or index_path.exists() or graph_path.exists() or geometry_path.exists()):
        raise FileExistsError(f"Output already exists: {output_path} or {report_path}; use --force to replace it")
    tippecanoe = shutil.which("tippecanoe")
    if not tippecanoe:
        raise RuntimeError("tippecanoe is required to create PMTiles; see scripts/README-network-pmtiles.md")
    network = load_network(network_path)
    country_statuses = load_country_statuses(country_status_path)
    segments, nodes = network.get("segments"), network.get("nodes")
    if not isinstance(segments, list) or not segments or not isinstance(nodes, list) or not nodes:
        raise ValueError("Network JSON must contain non-empty segments and nodes lists")
    for kind, items in (("segment", segments), ("node", nodes)):
        ids = [item.get("id") for item in items]
        if any(not isinstance(i, str) or not i for i in ids) or len(set(ids)) != len(ids):
            raise ValueError(f"Each {kind} must have a unique, non-empty string id")
    node_ids = {node["id"] for node in nodes}
    for segment in segments:
        if segment.get("start_node") not in node_ids or segment.get("end_node") not in node_ids:
            raise ValueError(f"Segment {segment['id']} references a missing endpoint node")
    post_features = load_feature_collection(posts_path)
    posts = {}
    for feature in post_features:
        properties = feature.get("properties", {})
        post_id = properties.get("id")
        if post_id:
            if post_id in posts:
                raise ValueError(f"Duplicate border-post ID: {post_id}")
            posts[post_id] = properties
    missing_posts = sorted({n["border_post_id"] for n in nodes if n.get("border_post_id") and n["border_post_id"] not in posts})
    if missing_posts:
        raise ValueError(f"Border-post records missing for {len(missing_posts)} node(s): {', '.join(missing_posts[:10])}")

    references = track_references(network)
    track_lengths = track_lengths_km(network)
    missing_refs = [s["id"] for s in segments if s["id"] not in references]
    if missing_refs:
        raise ValueError(f"Segments without track references: {missing_refs[:10]}")
    ferry_hints = ferry_terminal_hints(network)
    ferry_nodes = set(ferry_hints)
    # Ports at both ends of a ferry shorter than 1 km are not geocoded.
    skipped_ports = short_ferry_endpoint_nodes(segments)
    qualifying_port_segments = segment_port_segments(segments)
    segment_port_node_ids = {node_id for segment in qualifying_port_segments
                             for node_id in (segment["start_node"], segment["end_node"])}
    ports = [n for n in nodes if n["id"] in ferry_nodes and n["id"] not in skipped_ports and not n.get("border_post_id")]
    if geocoder == "mapbox":
        port_cities = mapbox_geocode_ports(ports, port_cache, os.environ.get("MAPBOX_ACCESS_TOKEN"), ferry_hints)
    elif geocoder == "nominatim":
        port_cities = reverse_geocode_ports(ports, port_cache)
    else:
        port_cities = lookup_port_cities(ports, port_cache, overpass_url)
    if qualifying_port_segments:
        segment_port_nodes = [n for n in nodes if n["id"] in segment_port_node_ids]
        cache = port_cache if geocoder == "nominatim" else segment_port_cache
        segment_port_names = reverse_geocode_ports(segment_port_nodes, cache)
        add_segment_port_names(segments, segment_port_names)
    country_features = load_feature_collection(country_path)
    ferry_countries, ferry_country_evidence = ferry_country_codes(segments, country_features, references)
    exported_nodes = [feature for n in nodes if (feature := node_feature(n, posts, port_cities)) is not None]
    print(f"Reclassifying {len(segments)} segments with {country_path}", flush=True)
    classification = reclassify_countries(network, country_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".network-tiles-", dir=output_path.parent) as directory:
        temp = Path(directory)
        segment_geojson = temp / "segments.ndjson"
        node_geojson = temp / "nodes.ndjson"
        archive = temp / "network.pmtiles"
        point_segments = []
        routing_properties = {}

        def segment_features():
            for segment in segments:
                feature = segment_feature(segment, max_zoom, references, ferry_countries, track_lengths, country_statuses)
                properties = feature["properties"]
                routing_properties[segment["id"]] = {
                    "mode": properties["mode"],
                    "countries": properties["countries"].split(",") if properties["countries"] else [],
                    **({"overlanding": properties["overlanding"]} if "overlanding" in properties else {}),
                }
                if feature["geometry"]["type"] == "Point":
                    point_segments.append({"id": segment["id"], "length_m": segment["length_m"]})
                yield feature

        write_ndjson(segment_geojson, segment_features())
        write_ndjson(node_geojson, exported_nodes)
        description = (f"Route segments and nodes; country labels sampled from {country_path.name} "
                       f"with a {classification['minimum_segment_fraction']:.0%} minimum segment share.")
        command = [tippecanoe, "--output", str(archive), "--name=Route segments and nodes", "--description", description,
                   f"--minimum-zoom={min_zoom}", f"--maximum-zoom={max_zoom}", "--base-zoom=0",
                   "--no-feature-limit", "--no-tile-size-limit", "--simplify-only-low-zooms",
                   "--no-simplification-of-shared-nodes", "--no-progress-indicator",
                   f"--attribution=© OpenStreetMap contributors{' | © Mapbox' if geocoder == 'mapbox' else ''}",
                   "-L", f"segments:{segment_geojson}", "-L", f"nodes:{node_geojson}"]
        print(f"Building {output_path} at zooms {min_zoom}–{max_zoom}", flush=True)
        result = subprocess.run(command, capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError(f"tippecanoe failed (exit {result.returncode}):\n{result.stderr[-5000:]}")
        if not archive.is_file() or archive.stat().st_size < 127:
            raise RuntimeError("tippecanoe did not produce a valid PMTiles header")
        with archive.open("rb") as handle:
            if handle.read(7) != b"PMTiles":
                raise RuntimeError("tippecanoe did not produce a valid PMTiles header")
        verifier = shutil.which("pmtiles")
        if verifier:
            checked = subprocess.run([verifier, "verify", str(archive)], capture_output=True, text=True)
            if checked.returncode:
                raise RuntimeError(f"PMTiles verification failed (exit {checked.returncode}):\n{checked.stdout[-2500:]}\n{checked.stderr[-2500:]}")
        report = {
            "input_network": {"path": str(network_path), "sha256": sha256(network_path)},
            "country_polygons": {"path": str(country_path), "sha256": sha256(country_path)},
            "country_statuses": {"path": str(country_status_path), "sha256": sha256(country_status_path)},
            "border_posts": {"path": str(posts_path), "sha256": sha256(posts_path)},
            "original_network_country_source": network.get("report", {}).get("sources", {}).get("countries"),
            "classification": classification,
            "layers": {"segments": len(segments), "nodes": len(exported_nodes)},
            "omitted_nodes": len(nodes) - len(exported_nodes),
            "ports": port_cities, "geocoder": geocoder, "ferry_endpoint_countries": ferry_country_evidence,
            "point_represented_segments": point_segments,
            "linked_waypoints": sum(bool(n.get("border_post_id")) for n in nodes),
            "zoom": {"min": min_zoom, "max": max_zoom},
            "archive_sha256": sha256(archive),
            "archive_validation": "pmtiles verify passed" if verifier else "PMTiles header checked; pmtiles verifier unavailable",
        }
        index = build_track_index(segments, references, track_lengths)
        index["archive_sha256"] = report["archive_sha256"]
        staged_index = temp / "tracks.json"
        staged_index.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        # One independently readable JSON record per segment. The graph's
        # byte offsets allow clients to load only the two route-end geometries.
        staged_geometry = temp / "geometry"
        geometry_index, geometry_hash = write_geometry_records(staged_geometry, segments)
        graph = {"version": 1, "archive_sha256": report["archive_sha256"], "geometry_sha256": geometry_hash,
                 "border_post_nodes": {n["id"]: n["border_post_id"] for n in nodes if n.get("border_post_id")}, "segments": [
            {**{"id": s["id"], "start_node": s["start_node"], "end_node": s["end_node"], "length_m": s["length_m"],
                "start_coordinate": s["coordinates"][0], "end_coordinate": s["coordinates"][-1],
                "name": references[s["id"]][0]["track_name"]},
             **routing_properties[s["id"]],
             **geometry_index[s["id"]],
             **{key: s[key] for key in ("port1", "port2") if key in s},
             **({"legacy_id": s["legacy_id"]} if s.get("legacy_id") else {}),
             # Hand-maintained attributes (duration, escort, permit, road speed, ...) used by the app.
             **segment_attribute_values(s)}
            for s in segments]}
        report["geometry_sha256"] = graph["geometry_sha256"]
        report["geometry_bytes"] = staged_geometry.stat().st_size
        staged_graph = temp / "graph.json"
        staged_graph.write_text(json.dumps(graph, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        staged_report = temp / "report.json"
        staged_report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(staged_geometry, geometry_path)
        os.replace(archive, output_path)
        os.replace(staged_report, report_path)
        os.replace(staged_index, index_path)
        os.replace(staged_graph, graph_path)
    print(f"Wrote {output_path}: {len(segments)} segments, {len(exported_nodes)} nodes, {report['linked_waypoints']} linked waypoints; "
          f"{len(point_segments)} sub-pixel segments represented as points", flush=True)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", default="combined-segmented.json", help="Segmented network JSON (not GPX)")
    parser.add_argument("--countries", default="countries-10m.geojson", help="Country polygons with ADM0_A3 IDs")
    parser.add_argument("--country-statuses", default="public/data/countries.json", help="Country data containing numeric overlanding statuses")
    parser.add_argument("--border-posts", default="public/data/border-posts.geojson", help="Named border-post GeoJSON")
    parser.add_argument("--output", default="segments-nodes.pmtiles")
    parser.add_argument("--min-zoom", type=int, default=0)
    parser.add_argument("--max-zoom", type=int, default=14)
    parser.add_argument("--port-cache", default="port-city-cache.json", help="Cached OSM city lookups")
    parser.add_argument("--segment-port-cache", default="port-segment-nominatim-cache.json",
                        help="Cached Nominatim reverse-geocoding results for ferry/shipping segment ports")
    parser.add_argument("--geocoder", choices=("overpass", "nominatim", "mapbox"), default="overpass", help="City lookup provider; Mapbox reads MAPBOX_ACCESS_TOKEN from the environment")
    parser.add_argument("--overpass-url", default="https://overpass-api.de/api/interpreter")
    parser.add_argument("--force", action="store_true", help="Replace an existing archive and report")
    args = parser.parse_args()
    try:
        build_archive(args.input, args.countries, args.border_posts, args.output,
                      args.min_zoom, args.max_zoom, args.force, args.port_cache, args.overpass_url, args.geocoder,
                      args.country_statuses, args.segment_port_cache)
    except (ValueError, FileNotFoundError, FileExistsError, RuntimeError) as error:
        parser.exit(1, f"Error: {error}\n")


if __name__ == "__main__":
    main()
