import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(shutil.which('osmium'), 'osmium is required')
class ExtractCountryPolygonsTests(unittest.TestCase):
    def test_relations_codes_holes_and_missing_geometry_are_reported(self):
        osm = '''<osm version="0.6" generator="test">
<node id="1" lat="0" lon="0"/><node id="2" lat="0" lon="4"/><node id="3" lat="4" lon="4"/><node id="4" lat="4" lon="0"/>
<node id="5" lat="1" lon="1"/><node id="6" lat="1" lon="2"/><node id="7" lat="2" lon="2"/><node id="8" lat="2" lon="1"/>
<way id="10"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="4"/><nd ref="1"/></way>
<way id="11"><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/></way>
<relation id="100"><member type="way" ref="10" role="outer"/><member type="way" ref="11" role="inner"/><tag k="type" v="boundary"/><tag k="boundary" v="administrative"/><tag k="admin_level" v="2"/><tag k="ISO3166-1:alpha3" v="XYZ"/><tag k="name" v="Country"/></relation>
<relation id="101"><member type="way" ref="999" role="outer"/><tag k="type" v="boundary"/><tag k="admin_level" v="2"/><tag k="ISO3166-1:alpha3" v="BAD"/></relation>
<relation id="102"><member type="way" ref="10" role="outer"/><tag k="type" v="boundary"/><tag k="admin_level" v="2"/><tag k="name" v="No code"/></relation>
</osm>'''
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); source = root / 'input.osm'; source.write_text(osm)
            out = root / 'output.geojson'
            cmd = [sys.executable, str(Path(__file__).with_name('extract_osm_country_polygons.py')), '--input', str(source), '--output', str(out)]
            result = subprocess.run(cmd, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            features = json.loads(out.read_text())['features']
            self.assertEqual(len(features), 1)
            self.assertEqual(features[0]['properties']['ADM0_A3'], 'XYZ')
            self.assertEqual(features[0]['properties']['osm_relation_id'], 100)
            coords = features[0]['geometry']['coordinates']
            self.assertEqual(len(coords[0]) if features[0]['geometry']['type'] == 'MultiPolygon' else len(coords), 2)
            report = json.loads((root / 'output.report.json').read_text())
            self.assertEqual(report['missing_relations'][0]['osm_relation_id'], 101)
            self.assertEqual(report['relations_without_valid_alpha3'][0]['osm_relation_id'], 102)
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main()
