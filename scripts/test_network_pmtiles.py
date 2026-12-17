"""Validate PMTiles properties using a small real archive when tools exist."""
import io
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from create_network_pmtiles import add_segment_port_names, build_archive, node_feature, segment_feature, load_network, build_track_index, track_lengths_km
from segment_routes import metres
from network_tile_enrichment import track_references, ferry_country_codes, city_cache_key, lookup_port_cities, ferry_terminal_hints, mapbox_geocode_ports, short_ferry_endpoint_nodes, segment_port_segments, reverse_geocode_ports


class NetworkPMTilesTests(unittest.TestCase):
    def test_reverse_geocoding_falls_back_to_first_display_name_component(self):
        response = {"address": {"county": "Governorate of Duba", "state": "Tabuk Province"},
                    "display_name": "Governorate of Duba, Tabuk Province, Saudi Arabia"}
        nodes = [{"id": "port", "coordinate": [35, 27]}]
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "ports.json"
            with patch("network_tile_enrichment.request.urlopen",
                       side_effect=lambda *args, **kwargs: io.BytesIO(json.dumps(response).encode())), \
                 patch("network_tile_enrichment.time.sleep"):
                result = reverse_geocode_ports(nodes, cache)
            self.assertEqual(result["port"]["name"], "Governorate of Duba")
            self.assertEqual(json.loads(cache.read_text())["entries"][city_cache_key(nodes[0]["coordinate"])]["name"],
                             "Governorate of Duba")

    def test_reverse_geocoding_prefers_detailed_settlement_and_rejects_empty_response(self):
        cases = [
            ({"address": {"town": "Duba"}, "display_name": "Governorate of Duba, Saudi Arabia"}, "Duba"),
            ({"address": {}, "display_name": " , "}, None),
        ]
        for detail, expected in cases:
            with self.subTest(detail=detail), tempfile.TemporaryDirectory() as directory:
                responses = [io.BytesIO(b'{"address": {}}'), io.BytesIO(json.dumps(detail).encode())]
                with patch("network_tile_enrichment.request.urlopen", side_effect=responses), \
                     patch("network_tile_enrichment.time.sleep"):
                    if expected is None:
                        with self.assertRaisesRegex(RuntimeError, "No settlement returned"):
                            reverse_geocode_ports([{"id": "port", "coordinate": [35, 27]}], Path(directory) / "ports.json")
                    else:
                        result = reverse_geocode_ports([{"id": "port", "coordinate": [35, 27]}], Path(directory) / "ports.json")
                        self.assertEqual(result["port"]["name"], expected)

    def test_only_long_ferry_and_shipping_segments_get_port_names(self):
        segments = [
            {"id": "ferry", "mode": "ferry", "length_m": 1000.1, "start_node": "a", "end_node": "b"},
            {"id": "shipping", "mode": "shipping", "length_m": 2000, "start_node": "b", "end_node": "c"},
            {"id": "short", "mode": "ferry", "length_m": 1000, "start_node": "d", "end_node": "e",
             "port1": "Stale", "port2": "Stale"},
            {"id": "land", "mode": "land", "length_m": 3000, "start_node": "f", "end_node": "g",
             "port1": "Stale", "port2": "Stale"},
        ]
        port_names = {node: {"name": name} for node, name in
                      (("a", "Alpha"), ("b", "Beta"), ("c", "Gamma"))}

        self.assertEqual([s["id"] for s in segment_port_segments(segments)], ["ferry", "shipping"])
        add_segment_port_names(segments, port_names)

        self.assertEqual((segments[0]["port1"], segments[0]["port2"]), ("Alpha", "Beta"))
        self.assertEqual((segments[1]["port1"], segments[1]["port2"]), ("Beta", "Gamma"))
        self.assertNotIn("port1", segments[2])
        self.assertNotIn("port2", segments[2])
        self.assertNotIn("port1", segments[3])
        self.assertNotIn("port2", segments[3])

    def test_port_names_are_included_in_segment_features(self):
        segment = {"id": "s", "coordinates": [[0, 0], [1, 1]], "countries": [],
                   "mode": "ferry", "length_m": 2000, "start_node": "a", "end_node": "b",
                   "port1": "Alpha", "port2": "Beta"}

        properties = segment_feature(segment)["properties"]

        self.assertEqual((properties["port1"], properties["port2"]), ("Alpha", "Beta"))

    def test_gpx_input_explains_json_requirement(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "network.gpx"
            path.write_text('<?xml version="1.0"?><gpx/>')
            with self.assertRaisesRegex(ValueError, r'GPX/XML;.*--input .*network\.json'):
                load_network(path)

    def test_invalid_json_includes_line_and_column(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "network.json"
            path.write_text('{bad}')
            with self.assertRaisesRegex(ValueError, r'Invalid segmented network JSON.*line 1, column 2'):
                load_network(path)

    def test_segment_properties_preserve_all_country_codes(self):
        segment = {"id": "s", "coordinates": [[0, 0], [1, 1]], "countries": ["CHN", "NPL"],
                   "mode": "land", "length_m": 100, "start_node": "a", "end_node": "b"}
        props = segment_feature(segment)["properties"]
        self.assertEqual(props["countries"], "CHN,NPL")
        self.assertEqual((props["country_1"], props["country_2"]), ("CHN", "NPL"))
        self.assertNotIn("country", props)
        segment["countries"] = ["NPL"]
        self.assertEqual(segment_feature(segment)["properties"]["country_code"], "NPL")

    def test_track_lengths_count_each_traversal_and_use_primary_track(self):
        segments = [{"id": "a", "coordinates": [[0, 0], [1, 0]], "length_m": 1400,
                     "countries": [], "mode": "land", "start_node": "x", "end_node": "y"},
                    {"id": "b", "coordinates": [[1, 0], [2, 0]], "length_m": 1100,
                     "countries": [], "mode": "land", "start_node": "y", "end_node": "z"}]
        network = {"segments": segments, "routes": [
            {"id": "r1", "name": "First", "parts": [{"segments": [
                {"segment_id": "a", "direction": "forward"}, {"segment_id": "b", "direction": "forward"},
                {"segment_id": "a", "direction": "reverse"}]}]},
            {"id": "r2", "name": "Second", "parts": [{"segments": [{"segment_id": "a", "direction": "forward"}]}]}]}
        lengths = track_lengths_km(network)
        self.assertEqual(lengths, {"r1": 4, "r2": 1})
        refs = track_references(network)
        props = segment_feature(segments[0], references=refs, track_lengths=lengths)["properties"]
        self.assertEqual(props["segment_length_km"], 1)
        self.assertEqual(props["track_length_km"], 4)
        self.assertEqual(build_track_index(segments, refs, lengths)["tracks"]["r2"]["length_km"], 1)

    def test_track_index_includes_all_shared_segments_and_full_bounds(self):
        segments = [{"id": "a", "coordinates": [[1, 2], [3, 4]]}, {"id": "b", "coordinates": [[-1, 3], [2, 5]]}]
        refs = {"a": [{"track_id": "t", "track_name": "Track"}, {"track_id": "u", "track_name": "Shared"}],
                "b": [{"track_id": "t", "track_name": "Track"}]}
        tracks = build_track_index(segments, refs)["tracks"]
        self.assertEqual(tracks["t"]["bbox"], [-1, 2, 3, 5])
        self.assertEqual(tracks["t"]["segment_ids"], ["a", "b"])
        self.assertEqual(tracks["u"]["segment_ids"], ["a"])

    def test_segment_is_open_is_its_own_value_and_overlanding_comes_from_the_countries(self):
        segment = {"id": "s", "coordinates": [[0, 0], [1, 1]], "countries": [],
                   "mode": "land", "length_m": 1, "start_node": "a", "end_node": "b", "is_open": 0}
        # The segment's own is_open (from Firestore) is exported as is, including 0.
        self.assertEqual(segment_feature(segment)["properties"]["is_open"], 0)
        self.assertNotIn("overlanding", segment_feature(segment)["properties"])
        del segment["is_open"]
        self.assertNotIn("is_open", segment_feature(segment)["properties"])
        segment["is_open"] = 0
        segment["countries"] = ["AAA", "BBB"]
        self.assertEqual(segment_feature(segment, country_statuses={"AAA": 3, "BBB": 1})["properties"]["overlanding"], 1)

    def test_shipping_mode_comes_from_the_segment_and_names_are_used_as_stored(self):
        # The segmenter records shipping in the segment mode and no longer prefixes track names.
        segment = {"id": "s", "coordinates": [[0, 0], [1, 1]], "countries": ["AAA"],
                   "mode": "shipping", "length_m": 100, "start_node": "a", "end_node": "b"}
        refs = {"s": [{"track_id": "r1", "track_name": "Singapore - Tokyo", "index": 2, "direction": "forward"},
                      {"track_id": "r2", "track_name": "Another track", "index": 0, "direction": "reverse"}]}
        props = segment_feature(segment, references=refs)["properties"]
        self.assertEqual(props["mode"], "shipping")
        self.assertEqual(props["name"], "Singapore - Tokyo")
        self.assertEqual(props["index"], 2)
        self.assertEqual(props["country_code"], "AAA")
        self.assertEqual(len(json.loads(props["tracks"])), 2)
        # A land segment is not turned into shipping by its track name.
        land = dict(segment, mode="land")
        refs["s"][0]["track_name"] = "Shipping Lookalike"
        props = segment_feature(land, references=refs)["properties"]
        self.assertEqual(props["mode"], "land")
        self.assertEqual(props["name"], "Shipping Lookalike")
    def test_nodes_include_border_posts_and_ports_only(self):
        node = {"id": "node-1", "coordinate": [1, 2], "border_post_id": "post-1"}
        props = node_feature(node, {"post-1": {"name": "Crossing name", "is_open": 0}},
                             {"node-1": {"name": "City"}})["properties"]
        self.assertEqual(props, {"id": "node-1", "geohash": "s02equ0", "type": "border_post", "border_post": "post-1", "name": "Crossing name", "is_open": 0})
        node["border_post_id"] = None
        self.assertIsNone(node_feature(node, {}))
        self.assertEqual(node_feature(node, {}, {"node-1": {"name": "City"}})["properties"]["type"], "port")

    def test_shared_track_references_and_ferry_direction(self):
        network = {"routes": [{"id": "r1", "name": "Ferry Example", "parts": [{"segments": [{"segment_id": "s", "direction": "reverse"}]}]},
                              {"id": "r2", "name": "Ferry Other", "parts": [{"segments": [{"segment_id": "s", "direction": "forward"}]}]}]}
        refs = track_references(network)
        segment = {"id": "s", "coordinates": [[0, 0], [3, 0]], "countries": [], "mode": "ferry", "length_m": 1, "start_node": "a", "end_node": "b"}
        countries = [{"type": "Feature", "properties": {"ADM0_A3": code}, "geometry": {"type": "Polygon", "coordinates": [[[left, -1], [right, -1], [right, 1], [left, 1], [left, -1]]]}} for code, left, right in (("AAA", -1, 1), ("BBB", 2, 4))]
        endpoint_codes, _ = ferry_country_codes([segment], countries, refs)
        props = segment_feature(segment, references=refs, ferry_countries=endpoint_codes)["properties"]
        self.assertEqual(props["name"], "Example")
        self.assertEqual(props["countries"], "BBB,AAA")
        self.assertEqual(len(json.loads(props["tracks"])), 2)
        self.assertEqual(json.loads(props["tracks"])[0]["direction"], "reverse")

    def test_ferry_terminals_exclude_intermediate_segment_nodes(self):
        network = {"segments": [{"id": "a", "start_node": "first", "end_node": "middle"},
                                {"id": "b", "start_node": "last", "end_node": "middle"}],
                   "routes": [{"mode": "ferry", "name": "Ferry Alpha - Beta", "parts": [{"segments": [
                       {"segment_id": "a", "direction": "forward"}, {"segment_id": "b", "direction": "reverse"}]}]}]}
        self.assertEqual(ferry_terminal_hints(network), {"first": "Alpha", "last": "Beta"})

    def test_short_ferry_ends_are_not_geocoded(self):
        segments = [
            {"id": "short", "mode": "ferry", "start_node": "A", "end_node": "B", "length_m": 999.9},
            {"id": "long", "mode": "ferry", "start_node": "C", "end_node": "D", "length_m": 1000},
            {"id": "shared", "mode": "ferry", "start_node": "B", "end_node": "E", "length_m": 40000},
            {"id": "land", "mode": "land", "start_node": "X", "end_node": "Y", "length_m": 10},
        ]
        # A is only at a short ferry, so it is skipped. B also ends a long ferry, so it stays.
        # The 1000 m ferry is not short. Land segments never count.
        self.assertEqual(short_ferry_endpoint_nodes(segments), {"A"})

    def test_mapbox_reuses_its_permanent_cache_without_network(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "mapbox.json"
            coords = [10, 20]
            path.write_text(json.dumps({"provider": "Mapbox permanent reverse geocoding", "entries": {
                city_cache_key(coords): {"name": "Port city"}}}))
            result = mapbox_geocode_ports([{"id": "port", "coordinate": coords}], path, "token")
            self.assertEqual(result["port"]["name"], "Port city")

    def test_cached_port_city_needs_no_network(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cities.json"
            coords = [10, 20]
            path.write_text(json.dumps({"entries": {city_cache_key(coords): {"name": "Cached city", "distance_m": 123}}}))
            result = lookup_port_cities([{"id": "port", "coordinate": coords}], path, "http://invalid")
            self.assertEqual(result["port"]["name"], "Cached city")

    def test_subpixel_segment_is_a_point_with_its_original_id_and_length(self):
        segment = {"id": "tiny", "coordinates": [[0, 0], [0.00000001, 0]], "countries": ["ABC"],
                   "mode": "land", "length_m": 0.001, "start_node": "a", "end_node": "b"}
        feature = segment_feature(segment, max_zoom=14)
        self.assertEqual(feature["geometry"]["type"], "Point")
        self.assertEqual(feature["properties"]["representation"], "point")
        self.assertEqual(feature["properties"]["id"], "tiny")
        self.assertEqual(feature["properties"]["length_m"], 0.001)
        self.assertEqual(feature["properties"]["country_code"], "ABC")

    def test_invalid_coordinate_after_first_two_points_is_rejected(self):
        segment = {"id": "bad", "coordinates": [[0, 0], [1, 1], [2, 89]], "countries": [],
                   "mode": "land", "length_m": 1, "start_node": "a", "end_node": "b"}
        with self.assertRaisesRegex(ValueError, "outside the Web Mercator range"):
            segment_feature(segment)

    def test_existing_archive_is_not_overwritten_without_force(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "output.pmtiles"
            output.write_bytes(b"existing")
            with self.assertRaises(FileExistsError):
                build_archive("network.json", "countries.geojson", "posts.geojson", output)
            self.assertEqual(output.read_bytes(), b"existing")

    @unittest.skipUnless(shutil.which("tippecanoe") and shutil.which("tippecanoe-decode"), "tippecanoe tools unavailable")
    def test_archive_contains_reclassified_segments_and_named_post_nodes(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory)
            countries = {"type": "FeatureCollection", "features": []}
            for code, left, right in (("AAA", -1, 1), ("BBB", 1, 5)):
                countries["features"].append({"type": "Feature", "properties": {"ADM0_A3": code},
                    "geometry": {"type": "Polygon", "coordinates": [[[left, -1], [right, -1], [right, 1], [left, 1], [left, -1]]]}})
            posts = {"type": "FeatureCollection", "features": [{"type": "Feature",
                "properties": {"id": "post-1", "name": "Test crossing"},
                "geometry": {"type": "Point", "coordinates": [0, 0]}}]}
            segment = {"id": "segment-1", "coordinates": [[0, 0], [4, 1]], "countries": ["OLD"],
                       "country": "OLD", "mode": "land", "length_m": metres((0, 0), (4, 1)),
                       "start_node": "node-1", "end_node": "node-2",
                       "duration_hours": 30, "permit": True, "unpaved": False, "road_speed": 2, "is_open": 0}
            tiny = {"id": "segment-tiny", "coordinates": [[4, 1], [4.00000001, 1]], "countries": [],
                    "country": None, "mode": "land", "length_m": metres((4, 1), (4.00000001, 1)),
                    "start_node": "node-2", "end_node": "node-3"}
            nodes = [{"id": "node-1", "coordinate": [0, 0], "border_post_id": "post-1", "connections": [{"segment_id": "segment-1", "end": "start"}]},
                     {"id": "node-2", "coordinate": [4, 1], "border_post_id": None, "connections": [{"segment_id": "segment-1", "end": "end"}, {"segment_id": "segment-tiny", "end": "start"}]},
                     {"id": "node-3", "coordinate": [4.00000001, 1], "border_post_id": None, "connections": [{"segment_id": "segment-tiny", "end": "end"}]}]
            network = {"segments": [segment, tiny], "nodes": nodes, "routes": [{"id": "r", "name": "Test track", "parts": [{"segments": [{"segment_id": "segment-1", "direction": "forward"}, {"segment_id": "segment-tiny", "direction": "forward"}]}]}], "report": {"sources": {}}}
            for name, data in (("network.json", network), ("countries.geojson", countries), ("posts.geojson", posts)):
                (p / name).write_text(json.dumps(data))
            (p / "statuses.json").write_text(json.dumps({"countries": [
                {"id": "AAA", "parameters": {"overlanding": 3}},
                {"id": "BBB", "parameters": {"overlanding": 1}}]}))
            original = (p / "network.json").read_bytes()
            output = p / "network.pmtiles"
            report = build_archive(p / "network.json", p / "countries.geojson", p / "posts.geojson", output, max_zoom=2,
                                   country_status_path=p / "statuses.json")
            self.assertEqual((p / "network.json").read_bytes(), original)
            self.assertEqual(report["layers"], {"segments": 2, "nodes": 1})
            graph = json.loads(Path(str(output) + ".graph.json").read_text())
            self.assertEqual(graph["archive_sha256"], report["archive_sha256"])
            self.assertEqual(graph["border_post_nodes"], {"node-1": "post-1"})
            self.assertEqual({edge["id"] for edge in graph["segments"]}, {"segment-1", "segment-tiny"})
            self.assertEqual(graph["segments"][0]["start_node"], "node-1")
            self.assertEqual(graph["segments"][0]["start_coordinate"], [0, 0])
            self.assertEqual(graph["segments"][0]["end_coordinate"], [4, 1])
            self.assertEqual(graph["segments"][0]["name"], "Test track")
            self.assertEqual(graph["segments"][0]["mode"], "land")
            self.assertEqual(graph["segments"][0]["countries"], ["AAA", "BBB"])
            self.assertEqual(graph["segments"][0]["overlanding"], 1)
            # Hand-maintained attributes reach the app's graph; false is a value, absent fields stay absent.
            self.assertEqual({k: graph["segments"][0][k] for k in ("duration_hours", "permit", "unpaved", "road_speed", "is_open")},
                             {"duration_hours": 30, "permit": True, "unpaved": False, "road_speed": 2, "is_open": 0})
            for absent in ("duration_days", "escort", "shipping_transport", "driver_excluded", "bike_only", "passenger_only"):
                self.assertNotIn(absent, graph["segments"][0])
            self.assertNotIn("duration_hours", graph["segments"][1])
            geometry_path = Path(str(output) + ".geometry")
            self.assertEqual(graph["geometry_sha256"], __import__('hashlib').sha256(geometry_path.read_bytes()).hexdigest())
            for source_segment, edge in zip(network['segments'], graph['segments']):
                with geometry_path.open('rb') as handle:
                    handle.seek(edge['geometry_offset'])
                    record = json.loads(handle.read(edge['geometry_length']))
                self.assertEqual(record['id'], source_segment['id'])
                self.assertEqual(record['coordinates'], source_segment['coordinates'])
            index = json.loads(Path(str(output) + ".tracks.json").read_text())
            self.assertEqual(index["tracks"]["r"]["segment_ids"], ["segment-1", "segment-tiny"])
            self.assertEqual(index["archive_sha256"], report["archive_sha256"])
            self.assertEqual(index["tracks"]["r"]["length_km"], round((segment["length_m"] + tiny["length_m"]) / 1000))
            self.assertEqual(report["linked_waypoints"], 1)
            self.assertEqual(report["classification"]["changed_segment_count"], 2)
            self.assertEqual([s["id"] for s in report["point_represented_segments"]], ["segment-tiny"])
            decoded = subprocess.run(["tippecanoe-decode", str(output), "0", "0", "0"],
                                     capture_output=True, text=True, check=True)
            layers = {layer["properties"]["layer"]: layer["features"] for layer in json.loads(decoded.stdout)["features"]}
            self.assertEqual(set(layers), {"segments", "nodes"})
            segments = {feature["properties"]["id"]: feature for feature in layers["segments"]}
            self.assertEqual(set(segments), {"segment-1", "segment-tiny"})
            self.assertEqual(segments["segment-tiny"]["geometry"]["type"], "Point")
            self.assertEqual(segments["segment-tiny"]["properties"]["representation"], "point")
            props = segments["segment-1"]["properties"]
            self.assertEqual(props["id"], "segment-1")
            self.assertEqual(props["countries"], "AAA,BBB")
            self.assertEqual(props["overlanding"], 1)
            self.assertEqual(props["is_open"], 0)
            self.assertEqual((props["country_1"], props["country_2"]), ("AAA", "BBB"))
            point_props = {f["properties"]["id"]: f["properties"] for f in layers["nodes"]}
            self.assertEqual(point_props["node-1"]["border_post"], "post-1")
            self.assertEqual(point_props["node-1"]["name"], "Test crossing")
            self.assertEqual(point_props["node-1"]["geohash"], "s000000")
            self.assertNotIn("node-2", point_props)
            self.assertEqual(props["segment_length_km"], round(segment["length_m"] / 1000))
            self.assertEqual(props["track_length_km"], index["tracks"]["r"]["length_km"])
            self.assertEqual(props["name"], "Test track")
            self.assertEqual(props["index"], 0)
            # Hand-maintained attributes are in the tiles too: false is kept, absent values are not written.
            self.assertEqual({k: props[k] for k in ("duration_hours", "permit", "unpaved", "road_speed")},
                             {"duration_hours": 30, "permit": True, "unpaved": False, "road_speed": 2})
            self.assertNotIn("is_open", segments["segment-tiny"]["properties"])
            for absent in ("duration_days", "escort", "shipping_transport", "driver_excluded", "bike_only", "passenger_only"):
                self.assertNotIn(absent, props)
            self.assertNotIn("duration_hours", segments["segment-tiny"]["properties"])


if __name__ == "__main__":
    unittest.main()
