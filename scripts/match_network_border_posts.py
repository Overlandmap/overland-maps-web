#!/usr/bin/env python3
"""Match country-transition nodes in an existing segmented network to border posts."""

import argparse
import hashlib
import json
from pathlib import Path

from segment_routes import NetworkBuilder, features, write_outputs


def source(path):
    path = Path(path)
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return {'path': str(path), 'sha256': digest.hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', default='combined-segmented.json', help='Existing segmented network JSON')
    parser.add_argument('--output', default='combined-segmented-post-matched.gpx', help='New GPX and companion review files')
    parser.add_argument('--borders', default='public/data/borders.geojson')
    parser.add_argument('--border-posts', default='public/data/border-posts.geojson')
    parser.add_argument('--force', action='store_true', help='Replace existing output files')
    args = parser.parse_args()
    output = Path(args.output)
    if output.suffix.lower() != '.gpx':
        parser.error('--output must be a .gpx file')
    targets = [output, *(output.with_suffix(suffix) for suffix in ('.json', '.report.json', '.routes.csv', '.nodes.csv', '.segments.csv'))]
    inputs = {Path(path).resolve() for path in (args.input, args.borders, args.border_posts)}
    if any(path.resolve() in inputs for path in targets):
        parser.error('Output files must differ from all inputs')
    existing = [path for path in targets if path.exists()]
    if existing and not args.force:
        parser.error(f'Output already exists: {existing[0]}; use --force to replace it')
    network = json.loads(Path(args.input).read_text(encoding='utf-8'))
    if not isinstance(network.get('segments'), list) or not isinstance(network.get('nodes'), list) or not isinstance(network.get('routes'), list):
        parser.error('Input must contain segmented network nodes, segments and routes')
    # GPX round-trip validation compares tuples against the builder's native
    # coordinates; converting the loaded JSON does not change any numbers.
    for segment in network['segments']:
        segment['coordinates'] = [tuple(point) for point in segment['coordinates']]
    for node in network['nodes']:
        node['coordinate'] = tuple(node['coordinate'])
        node['anchors'] = [tuple(point) for point in node['anchors']]
    report = network['report']
    builder = NetworkBuilder([], [], features(args.borders), features(args.border_posts), report['tolerance_m'])
    builder.segments, builder.nodes, builder.report = network['segments'], network['nodes'], report
    builder.match_country_transition_posts()
    report['country_transition_post_sources'] = {
        'network': source(args.input), 'borders': source(args.borders), 'border_posts': source(args.border_posts)
    }
    write_outputs(network, output)


if __name__ == '__main__':
    main()
