"""Topology regressions: run with python -m unittest discover -s scripts -p test_segment_routes.py."""
from collections import defaultdict
import contextlib
import csv
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
import xml.etree.ElementTree as ET

from segment_routes import GPX, OM, NetworkBuilder, check_shapely, load_gpx, matched_zone, significant_countries, write_outputs, metres


def route(name, *paths):
    return {"id": name, "name": name, "source_type": "trk", "paths": [list(p) for p in paths]}


def country(code, left, right, holes=None):
    return {"type": "Feature", "properties": {"ADM0_A3": code},
            "geometry": {"type": "Polygon", "coordinates": [
                [[left, -1], [right, -1], [right, 1], [left, 1], [left, -1]], *(holes or [])]}}


def border(code="AB", x=0, first="A", second="B"):
    return {"type": "Feature", "properties": {"id": code, "country1": first, "country2": second},
            "geometry": {"type": "LineString", "coordinates": [[x, -1], [x, 1]]}}


def build(routes, countries=None, posts=None, borders=None, tolerance=0, zones=None, country_statuses=None):
    with contextlib.redirect_stdout(io.StringIO()):
        return NetworkBuilder(routes, countries or [], borders or [], posts or [], tolerance,
                              zone_features=zones, country_statuses=country_statuses).build()


class SegmentRoutesTests(unittest.TestCase):
    def test_osm_border_ways_use_country_codes_and_match_border_posts(self):
        countries = [country('AAA', -1, 0), country('BBB', 0, 1)]
        for feature, iso in zip(countries, ('AA', 'BB')):
            feature['properties'].update(ISO_A2=iso, ISO_A3=feature['properties']['ADM0_A3'])
        border_way = {'type': 'Feature', 'properties': {'osm_way_id': 123, 'iso_a': 'AA', 'iso_b': 'BB'},
                      'geometry': {'type': 'LineString', 'coordinates': [[0, -1], [0, 1]]}}
        post = {'type': 'Feature', 'properties': {'id': 'post', 'countries': 'AAA-BBB'},
                'geometry': {'type': 'Point', 'coordinates': [0.01, 0.001]}}
        network = build([route('road', [(-0.03, 0), (0.03, 0)])], countries=countries,
                        borders=[border_way], posts=[post], tolerance=1000)
        self.assertEqual(len(network['segments']), 2)
        self.assertEqual(network['report']['border_post_crossing_relocations'][0]['border_post_id'], 'post')
        self.assertTrue(any(n['border_post_id'] == 'post' for n in network['nodes']))
        self.assertIn('osm-way-123-AA-BB', network['report']['intersected_border_ids'])

    def test_osm_country_mapping_uses_iso3_to_disambiguate_shared_iso2(self):
        features = [country(code, left, right) for code, left, right in [('CLP', -3, -2), ('FRA', -1, 0), ('DEU', 0, 1)]]
        for feature, iso2, iso3 in zip(features, ['FR', 'FR', 'DE'], ['-99', 'FRA', 'DEU']):
            feature['properties'].update(ISO_A2=iso2, ISO_A3=iso3)
        way = {'type': 'Feature', 'properties': {'osm_way_id': 1, 'iso_a': 'FR', 'iso_b': 'DE'},
               'geometry': {'type': 'LineString', 'coordinates': [[0, -1], [0, 1]]}}
        builder = NetworkBuilder([], features, [way], [])
        self.assertEqual(builder.border_country_pairs['osm-way-1-DE-FR'], frozenset(('DEU', 'FRA')))

    def test_osm_ways_with_missing_country_codes_still_create_crossings(self):
        way = {'type': 'Feature', 'properties': {'osm_way_id': 1, 'iso_a': None, 'iso_b': 'BB'},
               'geometry': {'type': 'LineString', 'coordinates': [[0, -1], [0, 1]]}}
        network = build([route('road', [(-0.03, 0), (0.03, 0)])], borders=[way])
        self.assertEqual(len(network['segments']), 2)
        self.assertTrue(any((0, 0) in s['coordinates'] for s in network['segments']))

    def test_geohash_ids_preserve_parallel_segments_when_geometry_changes(self):
        def network(midpoint):
            return build([route("north", [(0, 0), (1, midpoint), (2, 0)]),
                          route("south", [(0, 0), (1, -1), (2, 0)])])
        first, edited = network(1), network(1.1)
        self.assertEqual(len(first["segments"]), 2)
        self.assertEqual({s["id"] for s in first["segments"]}, {s["id"] for s in edited["segments"]})
        for segment in first["segments"]:
            self.assertEqual(len(segment["id"].split("-")), 3)
            self.assertTrue(segment["legacy_id"].startswith("segment-"))
        self.assertEqual(first["report"]["geohash_id_collision_groups"], 1)

    def test_cli_combines_multiple_files_and_preserves_source_provenance(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def gpx(path, points):
                document = ET.Element(f"{{{GPX}}}gpx", {"version": "1.1", "creator": "test"})
                track = ET.SubElement(document, f"{{{GPX}}}trk")
                ET.SubElement(track, f"{{{GPX}}}name").text = "Same name"
                part = ET.SubElement(track, f"{{{GPX}}}trkseg")
                for lon, lat in points:
                    ET.SubElement(part, f"{{{GPX}}}trkpt", {"lon": str(lon), "lat": str(lat)})
                ET.ElementTree(document).write(path, encoding="utf-8", xml_declaration=True)

            a, b, c = root / "first route.gpx", root / "second.gpx", root / "crossing.gpx"
            gpx(a, [(-0.01, 0), (0.01, 0)])
            gpx(b, [(0.01, 0), (-0.01, 0)])
            gpx(c, [(0, -0.01), (0, 0.01)])
            empty = root / "empty.geojson"
            empty.write_text(json.dumps({"type": "FeatureCollection", "features": []}))
            output = root / "combined.gpx"
            command = [sys.executable, str(Path(__file__).with_name("segment_routes.py")),
                       "--input", str(a), str(b), "--input", str(c), "--output", str(output),
                       "--countries", str(empty), "--borders", str(empty), "--border-posts", str(empty),
                       "--zones", str(empty),
                       "--tolerance", "0", "--skip-firestore"]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            network = json.loads(output.with_suffix(".json").read_text())
            self.assertEqual(len(network["segments"]), 4)
            self.assertEqual([r["id"] for r in network["routes"]], ["route-001", "route-002", "route-003"])
            self.assertEqual([r["source_file"] for r in network["routes"]], [str(a), str(b), str(c)])
            self.assertEqual([r["source_track_index"] for r in network["routes"]], [1, 1, 1])
            refs = [{ref["segment_id"] for ref in r["parts"][0]["segments"]} for r in network["routes"]]
            self.assertEqual(refs[0], refs[1])
            self.assertFalse(refs[0] & refs[2])
            sources = network["report"]["sources"]
            self.assertEqual(sources["gpx"], sources["gpx_inputs"][0])
            self.assertEqual([entry["path"] for entry in sources["gpx_inputs"]], [str(a), str(b), str(c)])
            self.assertEqual([entry["sha256"] for entry in sources["gpx_inputs"]],
                             [hashlib.sha256(path.read_bytes()).hexdigest() for path in (a, b, c)])
            ns = {"g": GPX, "om": OM}
            xml_routes = ET.parse(output).findall("g:extensions/om:routeNetwork/om:route", ns)
            self.assertEqual([entry.attrib["sourceFile"] for entry in xml_routes], [str(a), str(b), str(c)])
            self.assertEqual([entry.attrib["sourceTrackIndex"] for entry in xml_routes], ["1", "1", "1"])
            with output.with_suffix(".routes.csv").open(newline="") as file:
                rows = list(csv.DictReader(file))
            self.assertEqual({row["source_file"] for row in rows}, {str(a), str(b), str(c)})
            self.assertEqual({row["source_track_index"] for row in rows}, {"1"})

            # Existing no-argument defaults still select one tracks.GPX file.
            (root / "tracks.GPX").write_bytes(a.read_bytes())
            default_country = country("TEST_COUNTRY", -1, 1)
            default_country["properties"]["id"] = "WRONG_ID"
            (root / "countries-10m.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [default_country]}))
            (root / "public/data").mkdir(parents=True)
            (root / "public/data/countries.json").write_text(json.dumps({"countries": [
                {"id": "TEST_COUNTRY", "parameters": {"adm0_a3": "TEST_COUNTRY", "overlanding": 2}}]}))
            defaults = [sys.executable, str(Path(__file__).with_name("segment_routes.py").resolve()),
                        "--borders", str(empty), "--border-posts", str(empty),
                        "--tolerance", "0", "--skip-firestore"]
            result = subprocess.run(defaults, cwd=root, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            single = json.loads((root / "tracks-segmented.json").read_text())
            self.assertEqual([r["id"] for r in single["routes"]], ["route-001"])
            self.assertEqual(single["routes"][0]["source_file"], "tracks.GPX")
            self.assertEqual(single["segments"][0]["countries"], ["TEST_COUNTRY"])
            self.assertEqual(single["segments"][0]["overlanding"], 2)
            self.assertTrue(all(len(node["geohash"]) == 7 for node in single["nodes"]))
            self.assertEqual(single["report"]["sources"]["countries"]["path"], "countries-10m.geojson")
            self.assertEqual(single["report"]["sources"]["gpx_inputs"], [single["report"]["sources"]["gpx"]])

    def test_country_requires_adm0_a3_even_if_an_id_is_present(self):
        feature = country("ABC", -1, 1)
        feature["properties"] = {"id": "OTHER"}
        with self.assertRaisesRegex(ValueError, "non-empty ADM0_A3"):
            build([route("a", [(0, 0), (0.01, 0)])], [feature])

    def test_cli_rejects_overwriting_any_input(self):
        with tempfile.TemporaryDirectory() as directory:
            a, b = Path(directory) / "a.gpx", Path(directory) / "b.gpx"
            a.write_text("first input")
            b.write_text("second input")
            result = subprocess.run([sys.executable, str(Path(__file__).with_name("segment_routes.py")),
                                     "--input", str(a), str(b), "--output", str(b)], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Output must differ from every input", result.stderr)
            self.assertEqual(b.read_text(), "second input")

    def test_country_threshold_includes_exactly_ten_percent(self):
        self.assertEqual(significant_countries({"A": 80, "B": 10, "C": 9.999, None: 0.001}, 100), ["A", "B"])
        self.assertEqual(significant_countries({"KGZ": 71117.55, "CHN": 3996.6}, 75114.1499917867), ["KGZ"])

    def test_ninety_one_percent_country_excludes_nine_percent_country(self):
        network = build([route("a", [(0, 0), (0.0182, 0), (0.02, 0)])],
                        countries=[country("A", -1, 0.0182), country("B", 0.0182, 1)])
        segment = network["segments"][0]
        self.assertEqual(segment["countries"], ["A"])
        self.assertEqual(segment["country"], "A")
        self.assertEqual(segment["country_status"], "assigned")
        self.assertEqual(segment["ignored_countries"], ["B"])

    def test_multi_country_log_reports_segment_id_and_full_length_percentages(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            network = NetworkBuilder([route("a", [(0, 0), (0.01, 0), (0.02, 0)])],
                                     [country("A", -1, 0.01), country("B", 0.01, 1)], [], [], 0).build()
        segment = network["segments"][0]
        self.assertIn(f"Multi-country segment {segment['id']}: A: 50.00%, B: 50.00% (of total segment length)", output.getvalue())

    def test_country_threshold_uses_full_length_including_water(self):
        self.assertEqual(significant_countries({"A": 9.999, None: 90.001}, 100), [])
        self.assertEqual(significant_countries({"A": 1}, 0), [])

    def test_small_country_portion_is_excluded_but_evidence_is_retained(self):
        network = build([route("a", [(0, 0), (0.0194, 0), (0.02, 0)])],
                        countries=[country("A", -1, 0.0194), country("B", 0.0194, 1)])
        segment = network["segments"][0]
        self.assertEqual(segment["countries"], ["A"])
        self.assertEqual(segment["country"], "A")
        self.assertEqual(segment["ignored_countries"], ["B"])
        self.assertTrue(any(item["country"] == "B" and item["sampled_length_m"] > 0 for item in segment["country_evidence"]))
        self.assertEqual(network["report"]["ignored_country_memberships"], 1)

    def test_substantial_second_country_is_kept(self):
        network = build([route("a", [(0, 0), (0.0176, 0), (0.02, 0)])],
                        countries=[country("A", -1, 0.0176), country("B", 0.0176, 1)])
        segment = network["segments"][0]
        self.assertEqual(segment["countries"], ["A", "B"])
        self.assertEqual(segment["ignored_countries"], [])
        self.assertEqual(segment["country_status"], "multi_country")

    def test_old_shapely_reports_required_version_and_loaded_module(self):
        old = SimpleNamespace(__version__="1.8.5", __file__="/old-env/shapely/__init__.py")
        with self.assertRaisesRegex(RuntimeError, r"requires Shapely 2.x.*1.8.5.*old-env"):
            check_shapely(old)

    def test_incomplete_shapely_module_reports_setup_instructions(self):
        incomplete = SimpleNamespace(__version__="2.0.0", __file__="/project/shapely.py")
        with self.assertRaisesRegex(RuntimeError, "requirements-route-segmentation.txt"):
            check_shapely(incomplete)

    def test_crossing_between_samples_splits_both_routes(self):
        network = build([route("a", [(-0.01, 0), (0.01, 0)]),
                         route("b", [(0, -0.01), (0, 0.01)])])
        self.assertEqual(len(network["segments"]), 4)
        center = next(n for n in network["nodes"] if n["coordinate"] == (0, 0))
        self.assertEqual(len(center["connections"]), 4)
        self.assertTrue(all(len(r["parts"][0]["segments"]) == 2 for r in network["routes"]))

    def test_reversed_shared_subsequence_deduplicates(self):
        network = build([route("a", [(0, 0), (1, 0), (2, 0), (3, 0)]),
                         route("b", [(2, 1), (2, 0), (1, 0), (1, -1)])])
        refs_a, refs_b = [r["parts"][0]["segments"] for r in network["routes"]]
        shared = set(r["segment_id"] for r in refs_a) & set(r["segment_id"] for r in refs_b)
        self.assertEqual(len(shared), 1)
        a = next(r for r in refs_a if r["segment_id"] in shared)
        b = next(r for r in refs_b if r["segment_id"] in shared)
        self.assertNotEqual(a["direction"], b["direction"])
        self.assertEqual(network["report"]["duplicate_source_edges"], 1)

    def test_polygon_crossings_never_create_cuts_and_multiple_countries_are_allowed(self):
        network = build([route("a", [(-2, 0), (2, 0)])], [country("A", -1, 0), country("B", 0, 1)])
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(network["segments"][0]["coordinates"], [(-2, 0), (2, 0)])
        self.assertEqual(network["segments"][0]["countries"], ["A", "B"])
        self.assertEqual(network["segments"][0]["country_status"], "multi_country")
        self.assertIsNone(network["segments"][0]["country"])
        self.assertFalse(network["report"]["warnings"])
        self.assertEqual(network["report"]["countryless_segments"], 0)

    def test_polygon_holes_never_split_a_track(self):
        hole = [[-0.1, -0.1], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1], [-0.1, -0.1]]
        network = build([route("a", [(-0.5, 0), (0.5, 0)])], [country("A", -1, 1, [hole])])
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(network["segments"][0]["country"], "A")

    def test_repeated_loop_and_u_turn_stay_in_one_segment(self):
        points = [(0, 0), (1, 0), (1, 1), (0, 0), (1, 0), (1, 1), (0, 0)]
        loop = build([route("loop", points)])
        self.assertEqual(len(loop["segments"]), 1)
        self.assertEqual(len(loop["routes"][0]["parts"][0]["segments"]), 1)
        turn = build([route("turn", [(0, 0), (1, 0), (2, 0), (1, 0), (0, 0)])])
        self.assertEqual(len(turn["segments"]), 1)
        self.assertEqual(len(turn["routes"][0]["parts"][0]["segments"]), 1)
        self.assertEqual(turn["segments"][0]["atom_count"], 4)

    def test_self_crossing_is_not_an_inter_route_junction(self):
        network = build([route("a", [(-0.01, -0.01), (0.01, 0.01),
                                    (0.01, -0.01), (-0.01, 0.01)])])
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(len(network["nodes"]), 2)
        self.assertEqual(network["report"]["inter_route_junctions"], 0)

    def test_partial_collinear_overlap(self):
        network = build([route("a", [(0, 0), (3, 0)]), route("b", [(1, 0), (2, 0)])])
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual(len(network["routes"][1]["parts"][0]["segments"]), 1)

    def test_near_t_junction_joins_nodes_but_keeps_exact_geometry(self):
        network = build([route("a", [(-0.01, 0), (0.01, 0)]),
                         route("b", [(0, 0.0005), (0, 0.01)])], tolerance=100)
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual(max(len(n["connections"]) for n in network["nodes"]), 3)
        self.assertLessEqual(network["report"]["max_node_anchor_distance_m"], 100)
        # Endpoints remain on their source geometry; tolerance affects topology.
        self.assertTrue(any((0, 0.0005) in s["coordinates"] for s in network["segments"]))

    def test_close_parallel_sections_are_not_duplicate_segments(self):
        network = build([route("a", [(-0.01, 0), (0.01, 0)]),
                         route("b", [(-0.01, 0.0005), (0.01, 0.0005)])], tolerance=100)
        refs = [{ref["segment_id"] for ref in r["parts"][0]["segments"]} for r in network["routes"]]
        self.assertFalse(refs[0] & refs[1])

    def test_intersection_near_a_route_endpoint_snaps_onto_it(self):
        # Route "b" ends ~0.2 m past where its final edge crosses route "a"
        # (the test1.gpx case). The crossing must move onto b's endpoint so the
        # tracks meet at one node instead of leaving a ~0.2 m, 2-point stub.
        routes = [route("a", [(-0.001, 0), (0.001, 0)]),
                  route("b", [(0, 0.0005), (0, -0.0000018)])]
        network = build([dict(r) for r in routes], tolerance=100)
        lengths = sorted(s["length_m"] for s in network["segments"])
        self.assertTrue(all(length >= 10 for length in lengths),
                        f"crossing near an endpoint must not leave a tiny segment: {lengths[:3]}")
        self.assertFalse(any(s["coordinates"][0] == s["coordinates"][-1] for s in network["segments"]),
                         "snapping must not produce a degenerate self-loop segment")
        # Route "a" and route "b" meet at exactly one shared node.
        nodes_of = defaultdict(set)
        for node in network["nodes"]:
            for connection in node["connections"]:
                nodes_of[connection["segment_id"]].add(node["id"])
        owners = {r["id"]: {ref["segment_id"] for part in r["parts"] for ref in part["segments"]}
                  for r in network["routes"]}
        shared = set().union(*(nodes_of[s] for s in owners["a"])) & set().union(*(nodes_of[s] for s in owners["b"]))
        self.assertEqual(len(shared), 1, "routes a and b must meet at exactly one node")

    def test_nearby_endpoints_unify_into_one_node_without_tiny_loops(self):
        # Two routes end ~1-2 m from each other near a point on a through route,
        # the "several endpoints meeting nearby" case. They must collapse to one
        # shared node with no tiny self-loop segment, and the through route's
        # endpoints must be preserved exactly.
        routes = [route("a", [(-0.01, 0), (0.01, 0)]),
                  route("b", [(0, 0.01), (0.0, 0.00001)]),
                  route("c", [(0.00002, 0.01), (0.00002, 0.0)])]
        network = build([dict(r) for r in routes], tolerance=100)
        loops = [s for s in network["segments"]
                 if s["start_node"] == s["end_node"] and s["length_m"] < MIN_INTERSECTION_SEGMENT_M]
        self.assertEqual(loops, [], "nearby endpoints must not leave a tiny self-loop")
        self.assertEqual(network["report"]["tiny_self_loops_remaining"], 0)
        # Routes a, b and c all meet at a single shared node.
        nodes_of = defaultdict(set)
        for node in network["nodes"]:
            for connection in node["connections"]:
                nodes_of[connection["segment_id"]].add(node["id"])
        owners = {r["id"]: {ref["segment_id"] for part in r["parts"] for ref in part["segments"]}
                  for r in network["routes"]}

        def route_nodes(route_id):
            return set().union(*(nodes_of[s] for s in owners[route_id]))

        self.assertTrue(route_nodes("a") & route_nodes("b") & route_nodes("c"),
                        "routes a, b and c must share a node")
        # The through route keeps its exact terminal coordinates.
        a_coords = []
        by_id = {s["id"]: s for s in network["segments"]}
        for ref in network["routes"][0]["parts"][0]["segments"]:
            seg = by_id[ref["segment_id"]]
            coords = seg["coordinates"] if ref["direction"] == "forward" else list(reversed(seg["coordinates"]))
            a_coords.extend(coords)
        self.assertEqual((a_coords[0], a_coords[-1]), ((-0.01, 0), (0.01, 0)))

    def test_near_junction_crossing_is_moved_off_a_tiny_segment(self):
        # Route "a" crosses "c" exactly at (0, 0), making (0, 0) a boundary on
        # "a". Route "b" starts ~5.5 m past that boundary, so its near-junction
        # projection onto "a" would otherwise carve off a sub-10 m segment.
        routes = [route("a", [(-0.01, 0), (0.01, 0)]),
                  route("c", [(0, -0.01), (0, 0.01)]),
                  route("b", [(0.00005, 0.00003), (0.00005, 0.01)])]
        network = build([dict(r) for r in routes], tolerance=100)
        lengths = [s["length_m"] for s in network["segments"]]
        self.assertTrue(all(length >= 10 for length in lengths),
                        f"snapped crossings must not leave sub-10 m segments: {sorted(lengths)[:3]}")
        # The projected junction snapped onto the existing (0, 0) crossing, so
        # route "b" still connects to the same node that "a" and "c" meet at.
        nodes_of = defaultdict(set)
        for node in network["nodes"]:
            for connection in node["connections"]:
                nodes_of[connection["segment_id"]].add(node["id"])
        owners = {r["id"]: {ref["segment_id"] for part in r["parts"] for ref in part["segments"]}
                  for r in network["routes"]}

        def route_nodes(route_id):
            return set().union(*(nodes_of[s] for s in owners[route_id]))

        self.assertTrue(route_nodes("a") & route_nodes("b"),
                        "route b must share a node with route a after snapping")

    def test_short_segments_are_written_to_a_companion_gpx(self):
        # Route "a" is crossed by "c" and "d" ~130 m apart, so "a" has one short
        # (<1 km) segment between the crossings plus several more short pieces.
        routes = [route("a", [(-0.01, 0), (0.01, 0)]),
                  route("c", [(0, -0.005), (0, 0.005)]),
                  route("d", [(0.0015, -0.005), (0.0015, 0.005)])]
        network = build([dict(r) for r in routes], tolerance=100)
        short_ids = {e["segment_id"] for e in network["report"]["short_segments"]}
        self.assertTrue(short_ids, "scenario should produce short segments")
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "net.gpx"
            with contextlib.redirect_stdout(io.StringIO()):
                write_outputs(network, output)
            short_path = output.with_name(output.stem + "-short" + output.suffix)
            self.assertTrue(short_path.exists(), "companion -short.gpx must be written")
            root = ET.parse(short_path).getroot()
            seg_ids = {e.attrib["id"] for e in
                       root.findall(f"{{{GPX}}}trk/{{{GPX}}}extensions/{{{OM}}}segment")}
            self.assertEqual(seg_ids, short_ids,
                             "short file must contain exactly the reported short segments")
            # Every short track carries its cause and the main file still has all segments.
            self.assertTrue(all(t.find(f"{{{GPX}}}extensions/{{{OM}}}segment/{{{OM}}}cause") is not None
                                for t in root.findall(f"{{{GPX}}}trk")))
            self.assertEqual(len(ET.parse(output).getroot().findall(f"{{{GPX}}}trk")),
                             len(network["segments"]))

    def test_shipping_prefix_is_dropped_from_route_names_but_mode_is_kept(self):
        routes = [route("Shipping Panama City - Bogota", [(0, 0), (1, 0)]),
                  route("Shipping  Dar es Salaam - Zanzibar", [(0, 1), (1, 1)]),
                  route("Ferry Varna - Batumi", [(0, 2), (1, 2)]),
                  route("Tanger - Dakar", [(0, 3), (1, 3)])]
        network = build([dict(r) for r in routes], tolerance=0)
        names = {r["name"]: r["mode"] for r in network["routes"]}
        self.assertEqual(names, {"Panama City - Bogota": "shipping", "Dar es Salaam - Zanzibar": "shipping",
                                 "Ferry Varna - Batumi": "ferry", "Tanger - Dakar": "land"})
        shipping = [s for s in network["segments"] if s["mode"] == "shipping"]
        self.assertTrue(shipping)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "net.gpx"
            with contextlib.redirect_stdout(io.StringIO()):
                write_outputs(network, output)
            root = ET.parse(output).getroot()
            self.assertTrue(all(t.findtext(f"{{{GPX}}}type") in ("land", "ferry", "shipping") for t in root.findall(f"{{{GPX}}}trk")))

    def test_border_post_id_and_gpx_roundtrip(self):
        post = {"type": "Feature", "properties": {"id": "existing-firestore-id", "name": "Test"},
                "geometry": {"type": "Point", "coordinates": [0, 0.0001]}}
        network = build([route("a", [(-0.01, 0), (0.01, 0)])],
                        countries=[country("A", -1, 0), country("B", 0, 1)],
                        borders=[border()], posts=[post], tolerance=100)
        node = next(n for n in network["nodes"] if n["border_post_id"])
        self.assertEqual(node["id"], "existing-firestore-id")
        self.assertEqual(node["coordinate"], (0, 0.0001))
        self.assertEqual(len(node["connections"]), 2)
        for connection in node["connections"]:
            segment = next(s for s in network["segments"] if s["id"] == connection["segment_id"])
            endpoint = segment["coordinates"][0 if connection["end"] == "start" else -1]
            self.assertEqual(endpoint, (0, 0))
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "network.gpx"
            with contextlib.redirect_stdout(io.StringIO()):
                write_outputs(network, output)
            root = ET.parse(output).getroot()
            self.assertEqual(root.tag, f"{{{GPX}}}gpx")
            self.assertEqual(len(root.findall(f"{{{GPX}}}trk")), 2)
            self.assertEqual(len(root.findall(f"{{{GPX}}}extensions/{{{OM}}}routeNetwork/{{{OM}}}route")), 1)
            self.assertEqual(len(load_gpx(output)), 2)

    def test_border_post_without_junction_does_not_split(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0]}}
        network = build([route("a", [(-0.01, 0), (0.01, 0)])], posts=[post], tolerance=100)
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(network["report"]["matched_border_posts"], 0)

    def test_different_country_junction_matches_post_within_three_km_without_changing_segments(self):
        roads = [route("crossing", [(-0.04, 0), (0.04, 0)])]
        countries = [country("A", -1, 0), country("B", 0, 1)]
        post = {"type": "Feature", "properties": {"id": "post", "countries": "A-B"},
                "geometry": {"type": "Point", "coordinates": [0, 0.02]}}
        baseline = build(roads, countries=countries, borders=[border()], tolerance=1000)
        result = build([route("crossing", [(-0.04, 0), (0.04, 0)])], countries=countries,
                       borders=[border()], posts=[post], tolerance=1000)
        self.assertEqual(result["segments"], baseline["segments"], 'Do not move or rename segments or their endpoint nodes')
        node = next(node for node in result["nodes"] if node["coordinate"] == (0, 0))
        self.assertEqual(node["border_post_id"], "post")
        self.assertEqual(node["id"], next(n["id"] for n in baseline["nodes"] if n["coordinate"] == (0, 0)))
        self.assertEqual(node["geohash"], next(n["geohash"] for n in baseline["nodes"] if n["coordinate"] == (0, 0)))
        self.assertEqual(node["border_post_match_method"], "country_transition")
        self.assertGreater(node["border_post_match_distance_m"], 1000)
        self.assertLess(node["border_post_match_distance_m"], 3000)
        self.assertEqual(len(node["connections"]), 2)
        self.assertEqual(len(result["report"]["country_transition_border_post_matches"]), 1)
        self.assertEqual(result["report"]["unmatched_country_transition_nodes"], [])
        before = json.dumps(result, sort_keys=True)
        builder = NetworkBuilder([], [], [border()], [post], tolerance=1000)
        builder.segments, builder.nodes, builder.report = result["segments"], result["nodes"], result["report"]
        with contextlib.redirect_stdout(io.StringIO()):
            builder.match_country_transition_posts()
        self.assertEqual(json.dumps(result, sort_keys=True), before, 'Reapplying the matching must be idempotent')
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "review.gpx"
            with contextlib.redirect_stdout(io.StringIO()):
                write_outputs(result, output)
            root = ET.parse(output).getroot()
            ns = {"g": GPX, "om": OM}
            waypoint = next(w for w in root.findall("g:wpt", ns)
                            if w.find("g:extensions/om:node", ns).get("id") == node["id"])
            self.assertEqual((float(waypoint.get("lon")), float(waypoint.get("lat"))), (0, 0))
            self.assertEqual(waypoint.find("g:extensions/om:node", ns).get("borderPostId"), "post")

    def test_country_transition_post_radius_and_unmatched_report(self):
        countries = [country("A", -1, 0), country("B", 0, 1)]
        for lat, expected in [(0.027, True), (0.028, False)]:
            with self.subTest(lat=lat):
                post = {"type": "Feature", "properties": {"id": "post"},
                        "geometry": {"type": "Point", "coordinates": [0, lat]}}
                network = build([route("crossing", [(-0.04, 0), (0.04, 0)])],
                                countries=countries, borders=[border()], posts=[post], tolerance=1000)
                node = next(node for node in network["nodes"] if node["coordinate"] == (0, 0))
                self.assertEqual(node["border_post_id"] == "post", expected)
                self.assertEqual(len(network["report"]["unmatched_country_transition_nodes"]), 0 if expected else 1)

    def test_country_transition_prefers_nearest_compatible_post(self):
        posts = [{"type": "Feature", "properties": {"id": name, "countries": pair},
                  "geometry": {"type": "Point", "coordinates": [0, lat]}}
                 for name, pair, lat in [("wrong", "A-C", 0.012), ("right", "A-B", 0.020)]]
        network = build([route("crossing", [(-0.04, 0), (0.04, 0)])],
                        countries=[country("A", -1, 0), country("B", 0, 1)],
                        borders=[border()], posts=posts, tolerance=1000)
        node = next(node for node in network["nodes"] if node["coordinate"] == (0, 0))
        self.assertEqual(node["border_post_id"], "right")

    def test_same_country_junction_does_not_get_extended_search(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0.02]}}
        network = build([route("crossing", [(-0.04, 0), (0.04, 0)])],
                        countries=[country("A", -1, 1)], borders=[border()], posts=[post], tolerance=1000)
        node = next(node for node in network["nodes"] if node["coordinate"] == (0, 0))
        self.assertIsNone(node["border_post_id"])
        self.assertEqual(network["report"]["country_transition_border_post_matches"], [])

    def test_same_post_can_identify_two_distinct_junctions_without_merging_them(self):
        post = {"type": "Feature", "properties": {"id": "post", "countries": "A-B"},
                "geometry": {"type": "Point", "coordinates": [0, 0.02]}}
        points = [(-0.02, 0), (0.02, 0), (0.02, 0.04), (-0.02, 0.04)]
        network = build([route("crossing twice", points)], countries=[country("A", -1, 0), country("B", 0, 1)],
                        borders=[border()], posts=[post], tolerance=1000)
        matches = [node for node in network["nodes"] if node["border_post_id"] == "post"]
        self.assertEqual(len(matches), 2)
        self.assertEqual(len({node["id"] for node in matches}), 2)
        self.assertEqual({node["coordinate"] for node in matches}, {(0, 0), (0, 0.04)})
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual(len(network["report"]["country_transition_border_post_matches"]), 2)

    def test_existing_network_can_be_matched_without_resegmenting(self):
        countries = [country("A", -1, 0), country("B", 0, 1)]
        network = build([route("crossing", [(-0.04, 0), (0.04, 0)])], countries=countries, borders=[border()], tolerance=1000)
        post = {"type": "Feature", "properties": {"id": "post", "countries": "A-B"},
                "geometry": {"type": "Point", "coordinates": [0, 0.02]}}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with contextlib.redirect_stdout(io.StringIO()):
                write_outputs(network, root / 'original.gpx')
            posts, borders = root / 'posts.json', root / 'borders.json'
            posts.write_text(json.dumps({'type': 'FeatureCollection', 'features': [post]}))
            borders.write_text(json.dumps({'type': 'FeatureCollection', 'features': [border()]}))
            output = root / 'matched.gpx'
            command = [sys.executable, str(Path(__file__).with_name('match_network_border_posts.py')),
                       '--input', str(root / 'original.json'), '--output', str(output),
                       '--borders', str(borders), '--border-posts', str(posts)]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            before = json.loads((root / 'original.json').read_text())
            after = json.loads((root / 'matched.json').read_text())
            self.assertEqual(after['segments'], before['segments'])
            self.assertEqual(after['routes'], before['routes'])
            self.assertEqual(next(node for node in after['nodes'] if node['coordinate'] == [0, 0])['border_post_id'], 'post')
            self.assertEqual(after['report']['country_transition_post_sources']['network']['path'], str(root / 'original.json'))
            again = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(again.returncode, 0)
            self.assertIn('Output already exists', again.stderr)

    def test_separate_border_line_does_not_create_same_country_fragment(self):
        network = build([route("a", [(-0.01, 0), (0.01, 0)])],
                        countries=[country("A", -1, 0), country("B", 0, 1)], borders=[border(x=0.00005)])
        self.assertEqual(len(network["segments"]), 2)
        self.assertEqual(len(network["nodes"]), 3)
        self.assertIn((0.00005, 0), [n["coordinate"] for n in network["nodes"]])
        self.assertNotIn((0, 0), [n["coordinate"] for n in network["nodes"]])

    def test_named_ferries_remain_whole_at_coastlines_and_sea_crossings(self):
        network = build([route("Ferry A", [(-0.01, 0), (0.01, 0)]),
                         route("ferry B", [(0, -0.01), (0, 0.01)])], countries=[country("A", -1, 0)])
        self.assertEqual(len(network["segments"]), 2)
        self.assertEqual(len(network["nodes"]), 4)
        self.assertTrue(all(s["mode"] == "ferry" and s["country"] is None for s in network["segments"]))

    def test_land_crossing_ferry_interior_creates_no_junction(self):
        for ferry in [[(-0.01, 0), (0.01, 0)], [(-0.01, 0), (0, 0), (0.01, 0)]]:
            for land in [[(0, -0.01), (0, 0.01)], [(0, -0.01), (0, 0), (0, 0.01)]]:
                with self.subTest(ferry=ferry, land=land):
                    network = build([route("Ferry crossing", ferry), route("land", land)])
                    self.assertEqual(len(network["segments"]), 2)
                    self.assertEqual(len(network["nodes"]), 4)
                    self.assertEqual(network["report"]["intersection_cut_events"], 0)
                    self.assertEqual(network["report"]["inter_route_junctions"], 0)
                    actual = next(s for s in network["segments"] if s["mode"] == "ferry")
                    self.assertIn(actual["coordinates"], [ferry, list(reversed(ferry))])

    def test_land_endpoint_on_ferry_interior_does_not_connect(self):
        network = build([route("Ferry", [(-0.01, 0), (0.01, 0)]),
                         route("land", [(0, 0), (0, 0.01)])])
        self.assertEqual(len(network["segments"]), 2)
        self.assertTrue(all(len(node["connections"]) == 1 for node in network["nodes"]))

    def test_ferry_endpoint_on_land_interior_connects_without_splitting_ferry(self):
        network = build([route("Ferry", [(0, 0), (0, 0.01)]),
                         route("land", [(-0.01, 0), (0.01, 0)])])
        self.assertEqual(sum(s["mode"] == "ferry" for s in network["segments"]), 1)
        self.assertEqual(sum(s["mode"] == "land" for s in network["segments"]), 2)
        node = next(n for n in network["nodes"] if n["coordinate"] == (0, 0))
        self.assertEqual(len(node["connections"]), 3)

    def test_nearby_matches_do_not_cut_ferry_interior_in_mixed_component(self):
        ferry = [(0, 0), (0.005, 0)]
        network = build([route("Ferry", ferry), route("land A", [(0, 0), (0, 0.005)]),
                         route("land B", [(0.001, 0.0001), (0.001, -0.005)])], tolerance=150)
        segment = next(s for s in network["segments"] if s["mode"] == "ferry")
        self.assertIn(segment["coordinates"], [ferry, list(reversed(ferry))])
        self.assertEqual(len(network["routes"][0]["parts"][0]["segments"]), 1)

    def test_ferry_border_crossing_does_not_insert_a_point(self):
        ferry = [(-0.01, 0), (0.01, 0)]
        network = build([route("Ferry", ferry)], borders=[border(x=0)])
        self.assertEqual(network["segments"][0]["coordinates"], ferry)
        self.assertEqual(len(network["nodes"]), 2)

    def test_shipping_and_ferry_crossings_remain_separate(self):
        network = build([route("Shipping A", [(-0.02, 0), (0.02, 0)]),
                         route("Ferry B", [(0, -0.02), (0, 0.02)]),
                         route("shipping C", [(-0.01, -0.02), (-0.01, 0.02)])])
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual(len(network["nodes"]), 6)
        self.assertEqual([r["mode"] for r in network["routes"]], ["shipping", "ferry", "shipping"])
        self.assertEqual(network["report"]["intersection_cut_events"], 0)
        self.assertEqual(network["report"]["shipping_routes"], 2)
        for route_definition in network["routes"]:
            self.assertEqual(len(route_definition["parts"][0]["segments"]), 1)

    def test_shipping_land_crossings_do_not_create_intersections(self):
        shipping = [(-0.01, 0), (0, 0), (0.01, 0)]
        for land in [[(0, -0.01), (0, 0.01)], [(0, -0.01), (0, 0), (0, 0.01)], [(0, 0), (0, 0.01)]]:
            with self.subTest(land=land):
                network = build([route("Shipping Strait", shipping), route("land", land)])
                self.assertEqual(len(network["segments"]), 2)
                self.assertTrue(all(len(node["connections"]) == 1 for node in network["nodes"]))
                segment = next(s for s in network["segments"] if s["mode"] == "shipping")
                self.assertIn(segment["coordinates"], [shipping, list(reversed(shipping))])

    def test_shipping_endpoint_connects_to_land_but_not_other_shipping_interior(self):
        network = build([route("Shipping Strait", [(0, 0), (0, 0.01)]),
                         route("land", [(-0.01, 0), (0.01, 0)])])
        self.assertEqual(sum(s["mode"] == "shipping" for s in network["segments"]), 1)
        self.assertEqual(sum(s["mode"] == "land" for s in network["segments"]), 2)
        self.assertEqual(len(next(n for n in network["nodes"] if n["coordinate"] == (0, 0))["connections"]), 3)
        network = build([route("Shipping A", [(-0.01, 0), (0.01, 0)]),
                         route("Shipping B", [(0, 0), (0, 0.01)])])
        self.assertEqual(len(network["segments"]), 2)
        self.assertTrue(all(len(node["connections"]) == 1 for node in network["nodes"]))

    def test_maritime_endpoints_connect_to_nearby_land_without_moving_track(self):
        points = [(0, 0.0005), (0, 0.01)]
        for name, mode in [("Ferry Strait", "ferry"), ("Shipping Strait", "shipping")]:
            with self.subTest(mode=mode):
                network = build([route(name, points), route("land", [(-0.01, 0), (0.01, 0)])], tolerance=100)
                maritime = next(s for s in network["segments"] if s["mode"] == mode)
                self.assertIn(maritime["coordinates"], [points, list(reversed(points))])
                self.assertEqual(sum(s["mode"] == "land" for s in network["segments"]), 2)
                self.assertEqual(max(len(node["connections"]) for node in network["nodes"]), 3)

    def test_shipping_border_crossing_does_not_insert_a_point(self):
        shipping = [(-0.01, 0), (0.01, 0)]
        network = build([route("Shipping Strait", shipping)], borders=[border(x=0)])
        self.assertEqual(network["segments"][0]["coordinates"], shipping)
        self.assertEqual(network["segments"][0]["mode"], "shipping")
        self.assertEqual(len(network["nodes"]), 2)

    def test_land_cuts_on_coincident_geometry_do_not_change_maritime_track(self):
        points = [(-0.01, 0), (0.01, 0)]
        for name, mode in [("Ferry X", "ferry"), ("Shipping X", "shipping")]:
            with self.subTest(mode=mode):
                network = build([route(name, points), route("same land", points),
                                 route("crossing land", [(0, -0.01), (0, 0.01)])],
                                borders=[border(x=0.005)])
                maritime = next(s for s in network["segments"] if s["mode"] == mode)
                self.assertEqual(maritime["coordinates"], points)
                self.assertEqual(len(network["routes"][0]["parts"][0]["segments"]), 1)
                self.assertGreaterEqual(sum(s["mode"] == "land" for s in network["segments"]), 4)

    def test_gap_returning_to_same_country_does_not_split(self):
        hole = [[-0.1, -0.1], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1], [-0.1, -0.1]]
        network = build([route("a", [(-0.5, 0), (0.5, 0)])], [country("A", -1, 1, [hole])])
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(network["segments"][0]["country"], "A")
        self.assertTrue(any(e["country"] is None for e in network["segments"][0]["country_evidence"]))

    def test_database_border_resolves_gap_between_different_countries(self):
        network = build([route("a", [(-0.5, 0), (0.5, 0)])],
                        [country("A", -1, -0.1), country("B", 0.1, 1)], borders=[border()])
        self.assertEqual(len(network["segments"]), 2)
        self.assertEqual({s["country"] for s in network["segments"]}, {"A", "B"})
        crossing = next(n for n in network["nodes"] if n["coordinate"] == (0, 0))
        self.assertEqual(crossing["border_ids"], ["AB"])

    def test_crossings_of_multiple_border_lines_between_samples(self):
        network = build([route("a", [(-0.5, 0), (0.5, 0)])],
                        [country("A", -1, -0.1), country("B", -0.1, 0.1), country("C", 0.1, 1)],
                        borders=[border("AB", -0.1), border("BC", 0.1, "B", "C")])
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual({s["country"] for s in network["segments"]}, {"A", "B", "C"})

    def test_country_polygons_do_not_change_segment_identity_or_geometry(self):
        routes = lambda: [route("a", [(-0.5, 0), (0.5, 0)])]
        first = build(routes(), [country("A", -1, 1)])
        second = build(routes(), [country("B", -1, 1)])
        self.assertEqual(first["segments"][0]["id"], second["segments"][0]["id"])
        self.assertEqual(first["segments"][0]["coordinates"], second["segments"][0]["coordinates"])
        self.assertEqual(first["segments"][0]["country"], "A")
        self.assertEqual(second["segments"][0]["country"], "B")

    def test_wholly_offshore_section_stays_countryless(self):
        network = build([route("a", [(2, 0), (3, 0)])], [country("A", -1, 1)])
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(network["segments"][0]["country_status"], "unassigned")
        self.assertIsNone(network["segments"][0]["country"])

    def test_multiple_track_parts_stay_separate(self):
        network = build([route("a", [(0, 0), (1, 0)], [(2, 0), (3, 0)])])
        self.assertEqual(len(network["routes"][0]["parts"]), 2)
        self.assertEqual(len(network["segments"]), 2)

    def test_endpoint_near_post_keeps_original_track_geometry(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0.005, 0]}}
        source = [(-0.02, 0), (0, 0)]
        network = build([route("a", source)], posts=[post], tolerance=1000)
        segment = network["segments"][0]
        self.assertEqual(segment["coordinates"], source)
        self.assertEqual(segment["end_node"], "post")
        self.assertEqual(segment["endpoint_connections"], [])
        self.assertEqual(segment["source_core_range"], [0, len(source)])
        self.assertEqual(network["report"]["border_post_endpoint_connections"], [])

    def test_endpoint_beyond_one_km_is_not_connected(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0.011, 0]}}
        network = build([route("a", [(-0.02, 0), (0, 0)])], posts=[post], tolerance=1000)
        self.assertEqual(network["segments"][0]["coordinates"][-1], (0, 0))
        self.assertEqual(network["report"]["border_post_endpoint_connections"], [])
        self.assertEqual(network["report"]["matched_border_posts"], 0)

    def test_coarse_border_crossing_moves_to_track_point_near_post(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0.002]}}
        coarse = border(x=0.02)
        coarse["properties"]["border_posts"] = {"post": "Crossing"}
        network = build([route("a", [(-0.01, 0), (0.04, 0)])],
                        posts=[post], borders=[coarse], tolerance=1000)
        self.assertEqual(len(network["segments"]), 2)
        node = next(n for n in network["nodes"] if n["border_post_id"] == "post")
        endpoints = [p for s in network["segments"] for p in (s["coordinates"][0], s["coordinates"][-1])]
        relocation = network["report"]["border_post_crossing_relocations"][0]
        self.assertEqual(endpoints.count(relocation["track_point"]), 2)
        self.assertAlmostEqual(relocation["track_point"][0], 0, places=8)
        self.assertNotIn((0.02, 0), endpoints)
        self.assertEqual(node["coordinate"], (0, 0.002))
        self.assertEqual(relocation["original_crossing"], (0.02, 0))
        self.assertTrue(all(not s["endpoint_connections"] for s in network["segments"]))

    def test_post_outside_tolerance_does_not_relocate_border_crossing(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0.012]}}
        coarse = border(x=0.02)
        coarse["properties"]["border_posts"] = {"post": "Crossing"}
        network = build([route("a", [(-0.01, 0), (0.04, 0)])],
                        posts=[post], borders=[coarse], tolerance=1000)
        self.assertEqual(len(network["segments"]), 2)
        self.assertIn((0.02, 0), [n["coordinate"] for n in network["nodes"]])
        self.assertEqual(network["report"]["border_post_crossing_relocations"], [])

    def test_near_post_without_corresponding_border_crossing_does_not_split(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0.002]}}
        coarse = border(x=0.02)
        coarse["properties"]["border_posts"] = {"post": "Crossing"}
        network = build([route("a", [(-0.01, 0), (0.01, 0)])],
                        posts=[post], borders=[coarse], tolerance=1000)
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(network["report"]["border_post_crossing_relocations"], [])

    def test_reversed_duplicate_border_records_share_relocated_cut(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0.002]}}
        first, second = border("AB", 0.02), border("BA", 0.02, "B", "A")
        second["properties"]["border_posts"] = {"post": "Crossing"}
        network = build([route("a", [(-0.01, 0), (0.04, 0)])],
                        posts=[post], borders=[first, second], tolerance=1000)
        self.assertEqual(len(network["segments"]), 2)
        node = next(n for n in network["nodes"] if n["border_post_id"] == "post")
        self.assertEqual(node["border_ids"], ["AB", "BA"])
        self.assertEqual(len(node["connections"]), 2)

    def test_crossing_post_must_be_within_ten_km_and_same_track_part(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0.1, 0]}}
        network = build([route("a", [(-0.01, 0), (0.11, 0)])], borders=[border()], posts=[post], tolerance=1000)
        self.assertEqual(network["report"]["border_post_crossing_relocations"], [])
        self.assertTrue(any((0, 0) in s["coordinates"] for s in network["segments"]))
        post["geometry"]["coordinates"] = [0.02, 0.02]
        network = build([route("a", [(-0.01, 0), (0.03, 0)], [(0.01, 0.02), (0.03, 0.02)])],
                        borders=[border()], posts=[post], tolerance=1000)
        self.assertEqual(network["report"]["border_post_crossing_relocations"], [])

    def test_crossing_moves_to_nearby_post_on_adjacent_source_edge(self):
        post = {"type": "Feature", "properties": {"id": "post", "countries": "A-B"},
                "geometry": {"type": "Point", "coordinates": [0.02, 0.002]}}
        network = build([route("a", [(-0.01, 0), (0.01, 0), (0.03, 0)])],
                        borders=[border()], posts=[post], tolerance=1000)
        endpoints = [p for s in network["segments"] for p in (s["coordinates"][0], s["coordinates"][-1])]
        target = network["report"]["border_post_crossing_relocations"][0]["track_point"]
        self.assertEqual(endpoints.count(target), 2)
        self.assertAlmostEqual(target[0], 0.02, places=8)
        self.assertTrue(any(n["border_post_id"] == "post" for n in network["nodes"]))

    def test_short_back_and_forth_between_posts_removes_splits_not_track(self):
        points = [(-0.01, 0), (0.01, 0), (0.01, 0.065), (-0.01, 0.065)]
        posts = [{"type": "Feature", "properties": {"id": post_id},
                  "geometry": {"type": "Point", "coordinates": [0.001, lat]}}
                 for post_id, lat in (("post-1", 0), ("post-2", 0.065))]
        network = build([route("a", points)], countries=[country("A", -1, 0), country("B", 0, 1)],
                        borders=[border()], posts=posts, tolerance=1000)
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(len(network["routes"][0]["parts"][0]["segments"]), 1)
        ignored = network["report"]["suppressed_short_border_oscillations"]
        self.assertEqual(len(ignored), 1)
        self.assertEqual(ignored[0]["countries"], ["A", "B"])
        self.assertEqual((ignored[0]["first_border_post_id"], ignored[0]["second_border_post_id"]), ("post-1", "post-2"))
        self.assertLess(ignored[0]["length_m"], 10000)
        geometry = network["segments"][0]["coordinates"]
        if network["routes"][0]["parts"][0]["segments"][0]["direction"] == "reverse":
            geometry = list(reversed(geometry))
        source_indices = [geometry.index(point) for point in points]
        self.assertEqual(source_indices, sorted(source_indices))
        self.assertEqual(network["segments"][0]["endpoint_connections"], [])

    def test_short_crossings_without_two_matched_posts_remain_separate(self):
        points = [(-0.01, 0), (0.01, 0), (0.01, 0.02), (-0.01, 0.02)]
        post = {"type": "Feature", "properties": {"id": "post-1"},
                "geometry": {"type": "Point", "coordinates": [0, 0]}}
        for posts in ([], [post]):
            with self.subTest(posts=len(posts)):
                network = build([route("a", points)], borders=[border()], posts=posts)
                self.assertEqual(len(network["segments"]), 3)
                self.assertEqual(network["report"]["suppressed_short_border_oscillations"], [])

    def test_unrelated_border_post_does_not_trigger_oscillation_suppression(self):
        points = [(-0.01, 0), (0.01, 0), (0.01, 0.02), (-0.01, 0.02)]
        posts = [{"type": "Feature", "properties": {"id": "one", "countries": "A-B"},
                  "geometry": {"type": "Point", "coordinates": [0, 0]}},
                 {"type": "Feature", "properties": {"id": "two", "countries": "B-C"},
                  "geometry": {"type": "Point", "coordinates": [0, 0.02]}}]
        network = build([route("a", points)], borders=[border()], posts=posts)
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual(network["report"]["suppressed_short_border_oscillations"], [])

    def test_oscillation_threshold_uses_track_length_strictly_below_10_km(self):
        def path_distance(lat):
            return metres((0, 0), (0.01, 0)) + metres((0.01, 0), (0.01, lat)) + metres((0.01, lat), (0, lat))
        for target, expected_segments in ((9999, 1), (10001, 3)):
            low, high = 0.0, 0.1
            for _ in range(50):
                middle = (low + high) / 2
                if path_distance(middle) < target:
                    low = middle
                else:
                    high = middle
            lat = (low + high) / 2
            points = [(-0.01, 0), (0.01, 0), (0.01, lat), (-0.01, lat)]
            posts = [{"type": "Feature", "properties": {"id": post_id},
                      "geometry": {"type": "Point", "coordinates": [0, y]}}
                     for post_id, y in (("post-1", 0), ("post-2", lat))]
            with self.subTest(target=target):
                network = build([route("a", points)], borders=[border()], posts=posts, tolerance=0.01)
                self.assertEqual(len(network["segments"]), expected_segments)

    def test_long_border_excursion_remains_separate_even_with_two_posts(self):
        points = [(-0.01, 0), (0.01, 0), (0.01, 0.075), (-0.01, 0.075)]
        posts = [{"type": "Feature", "properties": {"id": post_id},
                  "geometry": {"type": "Point", "coordinates": [0, lat]}}
                 for post_id, lat in (("post-1", 0), ("post-2", 0.075))]
        network = build([route("a", points)], borders=[border()], posts=posts)
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual(network["report"]["suppressed_short_border_oscillations"], [])

    def test_short_excursion_keeps_crossings_needed_by_another_route(self):
        points = [(-0.01, 0), (0.01, 0), (0.01, 0.02), (-0.01, 0.02)]
        posts = [{"type": "Feature", "properties": {"id": post_id},
                  "geometry": {"type": "Point", "coordinates": [0, lat]}}
                 for post_id, lat in (("post-1", 0), ("post-2", 0.02))]
        network = build([route("a", points), route("b", [(-0.002, -0.002), (0.002, 0.002)])],
                        borders=[border()], posts=posts)
        self.assertGreaterEqual(len(network["routes"][0]["parts"][0]["segments"]), 3)
        self.assertEqual(network["report"]["suppressed_short_border_oscillations"], [])
        self.assertTrue(any(node["coordinate"] == (0, 0) and len(node["connections"]) >= 3 for node in network["nodes"]))

    def test_short_excursion_preserves_junction_between_crossings(self):
        points = [(-0.01, 0), (0.01, 0), (0.01, 0.02), (-0.01, 0.02)]
        posts = [{"type": "Feature", "properties": {"id": post_id},
                  "geometry": {"type": "Point", "coordinates": [0, lat]}}
                 for post_id, lat in (("post-1", 0), ("post-2", 0.02))]
        network = build([route("a", points), route("b", [(0.005, 0.01), (0.015, 0.01)])],
                        borders=[border()], posts=posts)
        self.assertGreaterEqual(len(network["routes"][0]["parts"][0]["segments"]), 4)
        self.assertEqual(network["report"]["suppressed_short_border_oscillations"], [])
        self.assertTrue(any(node["coordinate"] == (0.01, 0.01) and len(node["connections"]) >= 3 for node in network["nodes"]))

    def test_reversed_border_records_suppress_the_same_short_excursion_once(self):
        points = [(-0.01, 0), (0.01, 0), (0.01, 0.02), (-0.01, 0.02)]
        posts = [{"type": "Feature", "properties": {"id": post_id},
                  "geometry": {"type": "Point", "coordinates": [0, lat]}}
                 for post_id, lat in (("post-1", 0), ("post-2", 0.02))]
        borders = [border("AB", 0, "A", "B"), border("BA", 0, "B", "A")]
        network = build([route("a", points)], borders=borders, posts=posts)
        self.assertEqual(len(network["segments"]), 1)
        self.assertEqual(len(network["report"]["suppressed_short_border_oscillations"]), 1)

    def test_border_touch_and_single_crossing_are_not_suppressed(self):
        points = [(-0.01, 0), (0, 0), (-0.01, 0.01), (0.01, 0.02)]
        posts = [{"type": "Feature", "properties": {"id": post_id},
                  "geometry": {"type": "Point", "coordinates": [0, lat]}}
                 for post_id, lat in (("post-1", 0), ("post-2", 0.015))]
        network = build([route("a", points)], borders=[border()], posts=posts)
        self.assertEqual(len(network["segments"]), 3)
        self.assertEqual(network["report"]["suppressed_short_border_oscillations"], [])

    def test_near_junction_cluster_chooses_center_covering_all_anchors(self):
        builder = NetworkBuilder([], [], [], [], tolerance=1000)
        a, b, c = (0, 0), (0.005, 0), (0.01, 0)
        builder.vertices = {a, b, c}
        builder.near_pairs = {(a, b), (b, c)}
        builder.junctions = set()
        builder.segments = []
        with contextlib.redirect_stdout(io.StringIO()):
            builder.make_nodes()
        self.assertEqual(len(builder.nodes), 1)
        self.assertEqual(builder.nodes[0]["coordinate"], b)
        self.assertEqual(builder.report["ambiguous_near_junctions"], [])

    def test_valid_ferry_endpoints_are_not_merged_into_one_node(self):
        builder = NetworkBuilder([], [], [], [], tolerance=1000)
        start, end = (0, 0), (0.007, 0)
        builder.vertices = {start, end}
        builder.near_pairs = {(start, end)}
        builder.junctions = set()
        builder.segments = [{
            "id": "ferry",
            "mode": "ferry",
            "coordinates": [start, end],
            "length_m": metres(start, end),
        }]
        with contextlib.redirect_stdout(io.StringIO()):
            builder.make_nodes()
        ferry = builder.segments[0]
        self.assertNotEqual(ferry["start_node"], ferry["end_node"])
        self.assertEqual(len(builder.nodes), 2)
        self.assertEqual(builder.report["ambiguous_near_junctions"], [])

    def test_segment_overlanding_status_and_zone_threshold(self):
        country_a = country("AAA", -1, 1)
        country_a["properties"]["overlanding"] = 2
        zone_feature = {"type": "Feature", "properties": {"id": "zone-doc-1"},
                        "geometry": {"type": "Polygon", "coordinates": [[[0, -1], [0.016, -1], [0.016, 1], [0, 1], [0, -1]]]}}
        # 80% inside zone -> matched
        network_in = build([route("in-zone", [(0, 0), (0.016, 0), (0.02, 0)])],
                           countries=[country_a], zones=[zone_feature])
        seg_in = network_in["segments"][0]
        self.assertEqual(seg_in["overlanding"], 2)
        self.assertEqual(seg_in["zone"], "zone-doc-1")
        # <80% inside zone -> not matched
        network_out = build([route("out-zone", [(0, 0), (0.016, 0), (0.021, 0)])],
                            countries=[country_a], zones=[zone_feature])
        seg_out = network_out["segments"][0]
        self.assertEqual(seg_out["overlanding"], 2)
        self.assertNotIn("zone", seg_out)
        self.assertEqual(matched_zone({"z1": 80.0}, 100.0), "z1")
        self.assertIsNone(matched_zone({"z1": 79.999}, 100.0))


if __name__ == "__main__":
    unittest.main()
