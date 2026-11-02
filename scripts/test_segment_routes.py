"""Topology regressions: run with python -m unittest discover -s scripts -p test_segment_routes.py."""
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

from segment_routes import GPX, OM, NetworkBuilder, check_shapely, load_gpx, significant_countries, write_outputs


def route(name, *paths):
    return {"id": name, "name": name, "source_type": "trk", "paths": [list(p) for p in paths]}


def country(code, left, right, holes=None):
    return {"type": "Feature", "properties": {"ADM0_A3": code},
            "geometry": {"type": "Polygon", "coordinates": [
                [[left, -1], [right, -1], [right, 1], [left, 1], [left, -1]], *(holes or [])]}}


def border(code="AB", x=0, first="A", second="B"):
    return {"type": "Feature", "properties": {"id": code, "country1": first, "country2": second},
            "geometry": {"type": "LineString", "coordinates": [[x, -1], [x, 1]]}}


def build(routes, countries=None, posts=None, borders=None, tolerance=0):
    with contextlib.redirect_stdout(io.StringIO()):
        return NetworkBuilder(routes, countries or [], borders or [], posts or [], tolerance).build()


class SegmentRoutesTests(unittest.TestCase):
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
                       "--tolerance", "0"]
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
            defaults = [sys.executable, str(Path(__file__).with_name("segment_routes.py").resolve()),
                        "--borders", str(empty), "--border-posts", str(empty),
                        "--tolerance", "0"]
            result = subprocess.run(defaults, cwd=root, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            single = json.loads((root / "tracks-segmented.json").read_text())
            self.assertEqual([r["id"] for r in single["routes"]], ["route-001"])
            self.assertEqual(single["routes"][0]["source_file"], "tracks.GPX")
            self.assertEqual(single["segments"][0]["countries"], ["TEST_COUNTRY"])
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

    def test_border_post_id_and_gpx_roundtrip(self):
        post = {"type": "Feature", "properties": {"id": "existing-firestore-id", "name": "Test"},
                "geometry": {"type": "Point", "coordinates": [0, 0.0001]}}
        network = build([route("a", [(-0.01, 0), (0.01, 0)])],
                        countries=[country("A", -1, 0), country("B", 0, 1)],
                        borders=[border()], posts=[post], tolerance=100)
        node = next(n for n in network["nodes"] if n["border_post_id"])
        self.assertEqual(node["id"], "existing-firestore-id")
        self.assertEqual(len(node["connections"]), 2)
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

    def test_endpoint_within_one_km_is_extended_to_exact_border_post(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0.005, 0]}}
        source = [(-0.02, 0), (0, 0)]
        network = build([route("a", source)], posts=[post], tolerance=1000)
        segment = network["segments"][0]
        self.assertEqual(segment["coordinates"][-1], (0.005, 0))
        self.assertEqual(segment["end_node"], "post")
        begin, stop = segment["source_core_range"]
        self.assertEqual(segment["coordinates"][begin:stop], source)
        self.assertEqual(len(segment["endpoint_connections"]), 1)
        self.assertLess(segment["endpoint_connections"][0]["length_m"], 1000)

    def test_endpoint_beyond_one_km_is_not_connected(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0.011, 0]}}
        network = build([route("a", [(-0.02, 0), (0, 0)])], posts=[post], tolerance=1000)
        self.assertEqual(network["segments"][0]["coordinates"][-1], (0, 0))
        self.assertEqual(network["report"]["border_post_endpoint_connections"], [])
        self.assertEqual(network["report"]["matched_border_posts"], 0)

    def test_coarse_crossing_uses_associated_post_within_one_km_of_track(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0.002]}}
        coarse = border(x=0.02)
        coarse["properties"]["border_posts"] = {"post": "Crossing"}
        network = build([route("a", [(-0.01, 0), (0.04, 0)])],
                        posts=[post], borders=[coarse], tolerance=1000)
        self.assertEqual(len(network["segments"]), 2)
        node = next(n for n in network["nodes"] if n["id"] == "post")
        self.assertEqual(node["coordinate"], (0, 0.002))
        self.assertEqual(node["border_ids"], ["AB"])
        for connection in node["connections"]:
            segment = next(s for s in network["segments"] if s["id"] == connection["segment_id"])
            p = segment["coordinates"][0 if connection["end"] == "start" else -1]
            self.assertEqual(p, (0, 0.002))
            self.assertNotIn((0.02, 0), segment["coordinates"])
        relocation = network["report"]["border_post_crossing_relocations"][0]
        self.assertLess(relocation["post_to_track_m"], 1000)
        self.assertGreater(relocation["crossing_shift_m"], 1000)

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

    def test_reversed_duplicate_border_records_share_post_cut(self):
        post = {"type": "Feature", "properties": {"id": "post"},
                "geometry": {"type": "Point", "coordinates": [0, 0.002]}}
        first, second = border("AB", 0.02), border("BA", 0.02, "B", "A")
        second["properties"]["border_posts"] = {"post": "Crossing"}
        network = build([route("a", [(-0.01, 0), (0.04, 0)])],
                        posts=[post], borders=[first, second], tolerance=1000)
        self.assertEqual(len(network["segments"]), 2)
        node = next(n for n in network["nodes"] if n["id"] == "post")
        self.assertEqual(node["border_ids"], ["AB", "BA"])
        self.assertEqual(len(node["connections"]), 2)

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


if __name__ == "__main__":
    unittest.main()
