#!/usr/bin/env python3
"""Create a reviewable, Firestore-ready routing graph from segmented routes."""
import argparse
import base64
import gzip
import hashlib
import json
import math
from pathlib import Path

from pyproj import Geod

from create_network_pmtiles import sha256
from network_geohash import geohash
from segment_attributes import segment_attribute_values
from network_tile_enrichment import ENDPOINT_COUNTRY_MODES, track_references, ferry_name

CHUNK_SIZE = 196608  # Base64 characters; multiple of four and comfortably below Firestore's document limit.
GEOD = Geod(ellps='WGS84')


def valid_id(value):
    return isinstance(value, str) and bool(value) and '/' not in value and value not in ('.', '..') and len(value.encode()) <= 1500


def point(value):
    if len(value) < 2 or not all(isinstance(x, (int, float)) and math.isfinite(x) for x in value[:2]):
        raise ValueError(f'Invalid coordinate: {value}')
    lon, lat = value[:2]
    if not -180 <= lon <= 180 or not -90 <= lat <= 90:
        raise ValueError(f'Coordinate out of range: {value}')
    return {'longitude': lon, 'latitude': lat}


def distance(a, b):
    return GEOD.inv(a[0], a[1], b[0], b[1])[2]


def create_graph(network, source_hash, post_features, tile_report=None):
    raw_segments, raw_nodes = network['segments'], network['nodes']
    segments_by_id = {s['id']: s for s in raw_segments}
    nodes_by_id = {n['id']: n for n in raw_nodes}
    if len(segments_by_id) != len(raw_segments) or len(nodes_by_id) != len(raw_nodes):
        raise ValueError('Duplicate segment or node IDs')
    if not all(valid_id(i) for i in (*segments_by_id, *nodes_by_id)):
        raise ValueError('Invalid Firestore document ID')
    refs = track_references(network)
    posts = {f['properties']['id']: f['properties'] for f in post_features if f.get('properties', {}).get('id')}
    ports = (tile_report or {}).get('ports', {})
    if tile_report and tile_report.get('input_network', {}).get('sha256') != source_hash:
        raise ValueError('PMTiles report refers to a different network; omit the report or regenerate it')
    graph_id = 'graph-' + source_hash[:20]
    edges, adjacency = [], {i: [] for i in nodes_by_id}
    gap_count = 0
    max_gap = 0
    for s in raw_segments:
        sid, coords = s['id'], s['coordinates']
        if len(coords) < 2 or sid not in refs:
            raise ValueError(f'Segment {sid} has no geometry or track reference')
        for p in coords:
            point(p)
        start, end = s['start_node'], s['end_node']
        if start not in nodes_by_id or end not in nodes_by_id:
            raise ValueError(f'Segment {sid} references a missing node')
        gaps = {}
        for side, endpoint, node_id in (('start', coords[0], start), ('end', coords[-1], end)):
            gaps[side] = round(distance(endpoint, nodes_by_id[node_id]['coordinate']), 3)
            if gaps[side] > 0.01:
                gap_count += 1
                max_gap = max(max_gap, gaps[side])
        # Round-trip JSON + deterministic gzip preserves the source numerical coordinates.
        raw_geometry = json.dumps(coords, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
        encoded = base64.b64encode(gzip.compress(raw_geometry, compresslevel=6, mtime=0)).decode('ascii')
        chunks = [encoded[i:i + CHUNK_SIZE] for i in range(0, len(encoded), CHUNK_SIZE)]
        length = float(s['length_m'])
        if not math.isfinite(length) or length < 0:
            raise ValueError(f'Invalid length for {sid}')
        mode = s.get('mode', 'land')
        countries = s.get('countries', [])
        if mode in ENDPOINT_COUNTRY_MODES and tile_report:
            evidence = tile_report.get('ferry_endpoint_countries', {})
            keys = [f'{coord[0]:.12f},{coord[1]:.12f}' for coord in (coords[0], coords[-1])]
            if any(key not in evidence for key in keys):
                raise ValueError(f'Ferry endpoint country missing in PMTiles report for {sid}')
            countries = [evidence[key]['country'] for key in keys]
        data = {
            'graph_id': graph_id, 'id': sid, 'mode': mode,
            'name': ferry_name(refs[sid][0]['track_name']) if mode == 'ferry' else refs[sid][0]['track_name'],
            'track_index': refs[sid][0]['index'],
            'start_node_id': start, 'end_node_id': end,
            'start_vertex': point(coords[0]), 'end_vertex': point(coords[-1]),
            'start_connector_m': gaps['start'], 'end_connector_m': gaps['end'],
            'length_m': length, 'routing_length_m': round(length + gaps['start'] + gaps['end'], 3),
            'directionality': 'unknown', 'observed_directions': sorted({r['direction'] for r in refs[sid]}),
            'tracks': refs[sid],
            'geometry_encoding': 'gzip-base64-json-lon-lat', 'geometry_chunk_count': len(chunks),
            'geometry_coordinate_count': len(coords), 'geometry_sha256': hashlib.sha256(raw_geometry).hexdigest(),
        }
        if mode == 'land' and len(countries) == 1:
            data['country'] = countries[0]
        else:
            data['countries'] = countries
        if s.get('overlanding') is not None:
            data['overlanding'] = s['overlanding']
        if s.get('zone') is not None:
            data['zone'] = s['zone']
        # Keep the hand-maintained attributes, so uploading the graph does not erase them from Firestore.
        data.update(segment_attribute_values(s))
        edges.append({'id': sid, 'data': data, 'geometry_chunks': chunks})
        for side, node_id, other, direction in (('start', start, end, 'forward'), ('end', end, start, 'reverse')):
            adjacency[node_id].append({'segment_id': sid, 'end': side, 'direction': direction,
                                       'other_node_id': other, 'connector_m': gaps[side]})
    nodes = []
    for n in raw_nodes:
        nid = n['id']
        connections = sorted(adjacency[nid], key=lambda c: (c['segment_id'], c['end']))
        source_connections = sorted((c['segment_id'], c['end']) for c in n.get('connections', []))
        if source_connections != [(c['segment_id'], c['end']) for c in connections]:
            raise ValueError(f'Node {nid} connections do not match segment endpoints')
        data = {'graph_id': graph_id, 'id': nid, 'location': point(n['coordinate']),
                'geohash': n.get('geohash') or geohash(n['coordinate']), 'connections': connections}
        post_id = n.get('border_post_id')
        if post_id:
            if post_id not in posts:
                raise ValueError(f'Missing border post {post_id}')
            data.update(type='border_post', border_post_id=post_id)
            for k in ('name', 'is_open'):
                if posts[post_id].get(k) is not None:
                    data[k] = posts[post_id][k]
        elif nid in ports:
            data.update(type='port', name=ports[nid]['name'])
        else:
            data['type'] = 'junction'
        nodes.append({'id': nid, 'data': data})
    # Validate each route's segment ordering without inventing edges between disconnected parts.
    for route in network.get('routes', []):
        for part in route.get('parts', []):
            previous = None
            for item in part.get('segments', []):
                s = segments_by_id[item['segment_id']]
                direction = item['direction']
                if direction not in ('forward', 'reverse'):
                    raise ValueError(f'Invalid traversal direction in {route["id"]}')
                start = s['start_node'] if direction == 'forward' else s['end_node']
                end = s['end_node'] if direction == 'forward' else s['start_node']
                if previous is not None and previous != start:
                    raise ValueError(f'Disconnected route part in {route["id"]}')
                previous = end
    return {'format_version': 1, 'graph_id': graph_id, 'source_sha256': source_hash,
            'summary': {'segment_count': len(edges), 'node_count': len(nodes),
                        'geometry_chunk_count': sum(len(s['geometry_chunks']) for s in edges),
                        'endpoint_gaps_over_1cm': gap_count, 'largest_endpoint_gap_m': max_gap},
            'segments': edges, 'nodes': nodes, 'routes': network.get('routes', [])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', default='combined-segmented-post-matched.json',
                        help='Segmented network JSON; must be the one the PMTiles archive was built from')
    parser.add_argument('--border-posts', default='public/data/border-posts.geojson')
    parser.add_argument('--tile-report', default='routes.pmtiles.report.json',
                        help='Optional PMTiles report used for node names and endpoint countries; use an empty string to omit enrichment')
    parser.add_argument('--output', default='routing-graph.json')
    parser.add_argument('--force', action='store_true')
    args = parser.parse_args()
    try:
        out = Path(args.output)
        input_paths = [Path(args.input), Path(args.border_posts)]
        if args.tile_report:
            input_paths.append(Path(args.tile_report))
        if out.resolve() in {p.resolve() for p in input_paths}:
            raise ValueError('Output must differ from each input')
        if out.exists() and not args.force:
            raise FileExistsError(f'{out} already exists; use --force to replace')
        network = json.loads(Path(args.input).read_text(encoding='utf-8'))
        posts = json.loads(Path(args.border_posts).read_text(encoding='utf-8'))['features']
        report = json.loads(Path(args.tile_report).read_text(encoding='utf-8')) if args.tile_report else None
        graph = create_graph(network, sha256(args.input), posts, report)
        temp = out.with_name(out.name + '.tmp')
        temp.write_text(json.dumps(graph, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n', encoding='utf-8')
        temp.replace(out)
        print(f'Wrote {out}: {graph["summary"]}')
    except (ValueError, KeyError, FileNotFoundError, FileExistsError) as exc:
        parser.exit(1, f'Error: {exc}\n')


if __name__ == '__main__':
    main()
