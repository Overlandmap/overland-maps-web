#!/usr/bin/env python3
"""Extract admin_level=2 country relation polygons directly from an OSM planet PBF."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from collections import Counter


def run(args, **kwargs):
    print('+', ' '.join(str(x) for x in args), flush=True)
    subprocess.run(args, check=True, **kwargs)


def source_relations(extract, work):
    relation_file = work / 'relations.osm.pbf'
    run(['osmium', 'tags-filter', str(extract), 'r/admin_level=2', '--omit-referenced', '-o', str(relation_file)])
    proc = subprocess.Popen(['osmium', 'cat', str(relation_file), '-f', 'osm'], stdout=subprocess.PIPE)
    expected, missing_code = {}, []
    try:
        for _, elem in ET.iterparse(proc.stdout, events=('end',)):
            if elem.tag == 'relation':
                tags = {t.get('k'): t.get('v') for t in elem.findall('tag')}
                code = tags.get('ISO3166-1:alpha3', '').strip().upper()
                if tags.get('admin_level') == '2' and re.fullmatch('[A-Z]{3}', code):
                    expected[int(elem.get('id'))] = {'country_code': code, 'name': tags.get('name:en') or tags.get('name', ''),
                                                     'iso_a2': tags.get('ISO3166-1:alpha2'), 'boundary': tags.get('boundary')}
                elif tags.get('admin_level') == '2':
                    missing_code.append({'osm_relation_id': int(elem.get('id')), 'name': tags.get('name:en') or tags.get('name', ''),
                                         'alpha3_tag': tags.get('ISO3166-1:alpha3')})
                elem.clear()
    finally:
        proc.stdout.close()
        rc = proc.wait()
    if rc:
        raise RuntimeError('Could not read source relations')
    return expected, missing_code


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', default='../planet/planet-latest.osm.pbf', help='Original OSM planet PBF')
    parser.add_argument('--output', default='countries-osm-admin2.geojson')
    parser.add_argument('--reuse-extract', help='Previously generated admin-level-2 PBF including members; must come from the same input snapshot')
    parser.add_argument('--force', action='store_true')
    args = parser.parse_args()
    source, output = Path(args.input), Path(args.output)
    report = output.with_suffix('.report.json'); errors = output.with_suffix('.errors.log')
    if not source.is_file(): parser.error(f'Input not found: {source}')
    if any(p.resolve() == source.resolve() for p in (output, report, errors)):
        parser.error('Output paths must differ from the input')
    if not args.force and any(p.exists() for p in (output, report, errors)):
        parser.error('Output, report or errors file already exists; use --force to replace')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='overland-osm-countries-') as directory:
        work = Path(directory)
        extract = Path(args.reuse_extract) if args.reuse_extract else work / 'admin2.osm.pbf'
        if not args.reuse_extract:
            run(['osmium', 'tags-filter', str(source), 'r/admin_level=2', '-o', str(extract)])
        if not extract.is_file(): raise ValueError(f'Extract not found: {extract}')
        expected, missing_code = source_relations(extract, work)
        print(f'Found {len(expected)} administrative level 2 relations with an alpha-3 code', flush=True)
        exported = work / 'areas.geojsonseq'
        error_file = work / 'osmium-errors.log'
        export_config = work / 'export.json'
        # Retain only the identifying tag so unrelated tagged member ways are
        # not exported as potentially gigabytes of unwanted polygons.
        export_config.write_text(json.dumps({'include_tags': ['ISO3166-1:alpha3']}))
        with error_file.open('w') as error_stream:
            run(['osmium', 'export', str(extract), '--config', str(export_config), '--geometry-types=polygon', '--attributes=type,id',
                 '--show-errors', '-f', 'geojsonseq', '-o', str(exported)], stderr=error_stream)
        written, seen, counts = 0, set(), Counter()
        temp_output = work / 'countries.geojson'
        with temp_output.open('w', encoding='utf-8') as dst, exported.open('r', encoding='utf-8') as src:
            dst.write('{"type":"FeatureCollection","features":[\n')
            for line in src:
                line = line.strip().lstrip('\x1e')
                if not line: continue
                feature = json.loads(line)
                p = feature.get('properties') or {}
                rid = p.get('@id')
                if p.get('@type') != 'relation' or rid not in expected: continue
                geometry = feature.get('geometry') or {}
                if geometry.get('type') not in ('Polygon', 'MultiPolygon'): continue
                if rid in seen: raise ValueError(f'Duplicate exported relation {rid}')
                seen.add(rid)
                code = expected[rid]['country_code']
                props = {'ADM0_A3': code, 'ISO3166-1:alpha3': code, 'ISO_A3': code, 'ISO_A2': expected[rid]['iso_a2'],
                         'name': expected[rid]['name'], 'osm_relation_id': rid,
                         'boundary': expected[rid]['boundary'], 'admin_level': '2'}
                record = {'type': 'Feature', 'properties': props, 'geometry': geometry}
                if written: dst.write(',\n')
                json.dump(record, dst, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
                written += 1; counts[code] += 1
            dst.write('\n]}\n')
        missing = [{'osm_relation_id': rid, **expected[rid]} for rid in sorted(expected.keys() - seen)]
        duplicates = {code: count for code, count in sorted(counts.items()) if count > 1}
        info = {'input': str(source), 'input_size_bytes': source.stat().st_size,
                'input_mtime_ns': source.stat().st_mtime_ns, 'extract': str(extract) if args.reuse_extract else 'generated directly from input',
                'expected_relations': len(expected), 'exported_relations': written,
                'missing_relations': missing, 'relations_without_valid_alpha3': missing_code,
                'codes_with_multiple_relations': duplicates,
                'error_log': str(errors), 'notes': ['Country code comes only from ISO3166-1:alpha3.',
                    'OSM administrative polygons can include maritime areas and may overlap. Missing or unassemblable relations are not invented.']}
        # Stage alongside destinations, then replace, allowing output on a different filesystem from the temporary directory.
        for destination, data_path in ((output, temp_output), (errors, error_file)):
            with tempfile.NamedTemporaryFile(dir=destination.parent, prefix='.' + destination.name + '.', delete=False) as staged:
                staged_path = Path(staged.name)
                try:
                    with data_path.open('rb') as source_stream:
                        while chunk := source_stream.read(1024 * 1024): staged.write(chunk)
                except BaseException:
                    staged_path.unlink(missing_ok=True)
                    raise
            os.replace(staged_path, destination)
        report.write_text(json.dumps(info, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(f'Wrote {written} polygons to {output}; {len(missing)} eligible relations were not exported. Report: {report}', flush=True)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        print(f'Error: {exc}', file=sys.stderr)
        sys.exit(1)
