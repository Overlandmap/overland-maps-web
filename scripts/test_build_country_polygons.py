import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class CountryPolygonTests(unittest.TestCase):
    def test_closed_border_and_reference_fallback_keep_disconnected_land(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ring = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]
            island = [[2, 0], [2.1, 0], [2.1, .1], [2, .1], [2, 0]]
            border = {'type': 'FeatureCollection', 'features': [{'type': 'Feature', 'properties': {'iso_a': 'AA', 'iso_b': 'BB'}, 'geometry': {'type': 'LineString', 'coordinates': ring}}]}
            refs = {'type': 'FeatureCollection', 'features': [
                {'type': 'Feature', 'properties': {'ADM0_A3': 'AAA', 'ISO_A2': 'AA'}, 'geometry': {'type': 'Polygon', 'coordinates': [ring]}},
                {'type': 'Feature', 'properties': {'ADM0_A3': 'BBB', 'ISO_A2': 'BB'}, 'geometry': {'type': 'MultiPolygon', 'coordinates': [[ring], [island]]}},
            ]}
            (root / 'borders.json').write_text(json.dumps(border)); (root / 'ref.json').write_text(json.dumps(refs))
            output = root / 'out.geojson'
            cmd = [sys.executable, str(Path(__file__).with_name('build_country_polygons.py')), '--borders', str(root/'borders.json'), '--reference', str(root/'ref.json'), '--output', str(output)]
            result = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            built = json.loads(output.read_text())['features']
            self.assertEqual([f['properties']['geometry_source'] for f in built], ['international_borders', 'reference'])
            self.assertEqual(len(built[1]['geometry']['coordinates']), 2)
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main()
