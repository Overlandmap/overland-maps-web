#!/usr/bin/env python3
"""Build reviewable country polygons from joined borders and reference land polygons."""
import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path

import shapely
from shapely.geometry import mapping, shape
from shapely.ops import polygonize_full


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--borders', default='international_borders_joined.geojson')
    parser.add_argument('--reference', default='countries-10m.geojson')
    parser.add_argument('--output', default='countries-from-international-borders.geojson')
    parser.add_argument('--force', action='store_true')
    args = parser.parse_args()
    out = Path(args.output)
    report_path = out.with_suffix('.report.json')
    if out.resolve() in (Path(args.borders).resolve(), Path(args.reference).resolve()) or report_path.resolve() in (Path(args.borders).resolve(), Path(args.reference).resolve()):
        parser.error('Output must differ from inputs')
    if not args.force and (out.exists() or report_path.exists()):
        parser.error('Output or report already exists; use --force to replace')
    print('Loading border lines and reference polygons', flush=True)
    features = json.loads(Path(args.borders).read_text())['features']
    refs = json.loads(Path(args.reference).read_text())['features']
    lines = defaultdict(list)
    for feature in features:
        p = feature['properties']
        geom = shape(feature['geometry'])
        for side in ('a', 'b'):
            iso = p.get('iso_' + side)
            if isinstance(iso, str) and len(iso) == 2:
                lines[iso.upper()].append(geom)
    output, report = [], []
    for feature in refs:
        p = feature['properties']
        code = p['ADM0_A3']
        name = p.get('NAME_EN') or p.get('NAME') or code
        ref = shapely.make_valid(shape(feature['geometry']))
        iso = p.get('ISO_A2')
        if not isinstance(iso, str) or len(iso) != 2 or not iso.isalpha():
            iso = p.get('ISO_A2_EH')
        iso = iso.upper() if isinstance(iso, str) and len(iso) == 2 and iso.isalpha() else None
        decision = {'country': code, 'iso_a2': iso, 'name': name, 'method': 'reference', 'reason': 'no matching border lines'}
        result = ref
        if iso and lines[iso] and ref.area:
            polygons, cuts, dangles, invalid = polygonize_full(lines[iso])
            decision.update(border_faces=len(polygons.geoms), dangling_lines=len(dangles.geoms),
                            cut_lines=len(cuts.geoms), invalid_rings=len(invalid.geoms))
            if polygons.geoms and not cuts.geoms and not dangles.geoms and not invalid.geoms:
                # Border-only faces do not indicate which side belongs to the
                # country. The reference resolves enclaves and duplicate faces.
                candidates = [poly for poly in polygons.geoms if ref.covers(poly.representative_point())]
                if candidates:
                    candidate = shapely.union_all(candidates)
                    shared = candidate.intersection(ref).area
                    precision = shared / candidate.area if candidate.area else 0
                    recall = shared / ref.area
                    decision.update(reference_overlap_precision=round(precision, 6), reference_overlap_recall=round(recall, 6))
                    parts = list(ref.geoms) if ref.geom_type == 'MultiPolygon' else [ref]
                    # Do not silently discard islands or other disconnected land.
                    components_present = all(part.area == 0 or candidate.intersection(part).area >= part.area * .5 for part in parts)
                    if precision >= .98 and recall >= .98 and components_present:
                        result = candidate
                        decision.update(method='international_borders', reason='closed border network agrees with reference')
                    else:
                        decision['reason'] = 'closed faces do not cover the reference country closely enough'
                else:
                    decision['reason'] = 'no closed face falls inside the reference country'
            else:
                decision['reason'] = 'border lines do not form a complete, unambiguous closed network'
        props = {'ADM0_A3': code, 'ISO_A2': iso, 'ISO_A2_EH': p.get('ISO_A2_EH'),
                 'ISO_A3': p.get('ISO_A3'), 'ISO_A3_EH': p.get('ISO_A3_EH'),
                 'name': name, 'geometry_source': decision['method']}
        output.append({'type': 'Feature', 'properties': props, 'geometry': mapping(result)})
        report.append(decision)
        print(f"{code}: {decision['method']} ({decision['reason']})", flush=True)
    summary = dict(Counter(item['method'] for item in report))
    out.write_text(json.dumps({'type': 'FeatureCollection', 'features': output}, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n')
    report_path.write_text(json.dumps({'borders': args.borders, 'reference': args.reference, 'summary': summary, 'countries': report}, ensure_ascii=False, indent=2) + '\n')
    print(f'Wrote {out} and {report_path}: {summary}', flush=True)


if __name__ == '__main__':
    main()
