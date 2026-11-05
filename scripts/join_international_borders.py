#!/usr/bin/env python3
"""Join border ways connected at exactly equal endpoints, by country pair."""
import argparse
import hashlib
import json
import os
from collections import Counter, defaultdict
from pathlib import Path
import tempfile


def country(properties, side):
    iso = str(properties.get('iso_' + side) or '').strip().upper()
    name = str(properties.get('country_' + side) or '').strip()
    if not iso and not name:
        raise ValueError(f'Missing country identity for side {side}')
    return ('iso', iso) if iso else ('name', name.casefold())


def join_features(features):
    groups = defaultdict(list)
    names = defaultdict(Counter)
    for index, feature in enumerate(features):
        p = feature.get('properties') or {}
        a, b = country(p, 'a'), country(p, 'b')
        pair = tuple(sorted((a, b)))
        for side, key in (('a', a), ('b', b)):
            name = str(p.get('country_' + side) or '').strip()
            if name:
                names[key][name] += 1
        geom = feature.get('geometry') or {}
        kind, coordinates = geom.get('type'), geom.get('coordinates')
        if kind == 'LineString':
            lines = [coordinates]
        elif kind == 'MultiLineString':
            lines = coordinates
        else:
            raise ValueError(f'Feature {index}: expected LineString or MultiLineString')
        if not isinstance(lines, list) or not lines:
            raise ValueError(f'Feature {index}: missing line geometry')
        source_ids = p.get('osm_way_ids') or ([p['osm_way_id']] if p.get('osm_way_id') is not None else [])
        for line in lines:
            if not isinstance(line, list) or len(line) < 2 or any(not isinstance(v, list) or len(v) != 2 or not all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v) for v in line):
                raise ValueError(f'Feature {index}: invalid 2D line geometry')
            groups[pair].append((line, source_ids))

    output = []
    stats = Counter(input_features=len(features), input_lines=sum(map(len, groups.values())))
    for pair in sorted(groups):
        edges = groups[pair]
        adjacency = defaultdict(list)
        for i, (line, _) in enumerate(edges):
            adjacency[tuple(line[0])].append(i)
            adjacency[tuple(line[-1])].append(i)
        remaining = set(range(len(edges)))
        while remaining:
            seed = min(remaining)
            component, stack = set(), [seed]
            while stack:
                i = stack.pop()
                if i in component:
                    continue
                component.add(i)
                line = edges[i][0]
                for p in (tuple(line[0]), tuple(line[-1])):
                    stack.extend(j for j in adjacency[p] if j not in component)
            remaining.difference_update(component)
            unused = set(component)
            trails = []
            degree = Counter()
            for i in component:
                line = edges[i][0]
                degree[tuple(line[0])] += 1
                degree[tuple(line[-1])] += 1

            def walk(start, first):
                current, edge = start, first
                result = []
                while edge is not None:
                    unused.remove(edge)
                    line = edges[edge][0]
                    if tuple(line[0]) != current:
                        line = list(reversed(line))
                    result.extend(line if not result else line[1:])
                    current = tuple(line[-1])
                    choices = [j for j in adjacency[current] if j in unused]
                    edge = min(choices) if degree[current] == 2 and choices else None
                return result

            for vertex in sorted(p for p, d in degree.items() if d != 2):
                for edge in sorted(adjacency[vertex]):
                    if edge in unused:
                        trails.append(walk(vertex, edge))
            while unused:
                edge = min(unused)
                trails.append(walk(tuple(edges[edge][0][0]), edge))
            source_ids = sorted({str(source) for i in component for source in edges[i][1]})
            signature = json.dumps([pair, sorted(component), source_ids], separators=(',', ':'), ensure_ascii=False).encode()
            properties = {
                'country_a': names[pair[0]].most_common(1)[0][0] if names[pair[0]] else pair[0][1],
                'country_b': names[pair[1]].most_common(1)[0][0] if names[pair[1]] else pair[1][1],
                'iso_a': pair[0][1] if pair[0][0] == 'iso' else '',
                'iso_b': pair[1][1] if pair[1][0] == 'iso' else '',
                'osm_way_id': 'joined-' + hashlib.sha256(signature).hexdigest()[:20],
                'osm_way_ids': source_ids,
                'source_line_count': len(component),
            }
            geometry = {'type': 'LineString', 'coordinates': trails[0]} if len(trails) == 1 else {'type': 'MultiLineString', 'coordinates': trails}
            output.append({'type': 'Feature', 'properties': properties, 'geometry': geometry})
            stats['branched_components'] += len(trails) > 1
            stats['output_lines'] += len(trails)
    stats['output_features'] = len(output)
    return output, stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', default='international_borders.geojson')
    parser.add_argument('--output', default='international_borders_joined.geojson')
    parser.add_argument('--force', action='store_true', help='Replace an existing output file')
    args = parser.parse_args()
    source, target = Path(args.input), Path(args.output)
    if source.resolve() == target.resolve():
        parser.error('Input and output must be different files')
    if target.exists() and not args.force:
        parser.error('Output already exists; use --force to replace it')
    data = json.loads(source.read_text(encoding='utf-8'))
    if data.get('type') != 'FeatureCollection' or not isinstance(data.get('features'), list):
        parser.error('Input must be a GeoJSON FeatureCollection')
    output, stats = join_features(data['features'])
    target.parent.mkdir(parents=True, exist_ok=True)
    temp_name = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=target.parent, prefix='.' + target.name + '.', delete=False) as file:
            temp_name = file.name
            json.dump({'type': 'FeatureCollection', 'features': output}, file, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
            file.write('\n')
        os.replace(temp_name, target)
    finally:
        if temp_name and os.path.exists(temp_name):
            os.unlink(temp_name)
    print(f"Joined {stats['input_lines']} lines into {stats['output_features']} connected features ({stats['branched_components']} contain branches). Wrote {target}")


if __name__ == '__main__':
    main()
