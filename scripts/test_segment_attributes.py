"""Segment attributes read from Firestore: python -m unittest discover -s scripts -p test_segment_attributes.py."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from segment_attributes import ATTRIBUTE_FIELDS, apply_segment_attributes, fetch_segment_documents, parse_value, segment_attribute_values
from segment_routes import write_outputs
from test_segment_routes import build, route


def network(*modes):
    segments = [{"id": f"s{i}", "mode": mode} for i, mode in enumerate(modes)]
    return {"segments": segments, "report": {"warnings": []}}


def quiet(function, *args):
    with contextlib.redirect_stdout(io.StringIO()):
        return function(*args)


class ParseValueTests(unittest.TestCase):
    def test_integers_booleans_and_road_speed_enum(self):
        self.assertEqual(parse_value("duration_hours", 36), 36)
        self.assertEqual(parse_value("duration_days", 0), 0)
        self.assertEqual(parse_value("duration_hours", 12.0), 12)  # Firestore can store a whole number as a double
        self.assertIs(parse_value("escort", False), False)
        self.assertEqual([parse_value("road_speed", n) for n in range(5)], [0, 1, 2, 3, 4])

    def test_is_open_is_imported_as_is(self):
        for value in (0, 1, 2, 3, 4, -1, 99):
            self.assertEqual(parse_value("is_open", value), value)
        self.assertEqual(parse_value("is_open", 2.0), 2)
        for value in (True, 1.5, "2", [1]):
            with self.assertRaises(ValueError, msg=repr(value)):
                parse_value("is_open", value)

    def test_wrong_types_and_out_of_range_values_are_rejected(self):
        for name, value in (("duration_hours", True), ("duration_hours", -1), ("duration_days", 1.5), ("duration_hours", "12"),
                            ("escort", 1), ("permit", "true"), ("road_speed", 5), ("road_speed", -1), ("road_speed", True),
                            ("unpaved", None)):
            with self.assertRaises(ValueError, msg=f"{name}={value!r}"):
                parse_value(name, value)


class ApplyAttributesTests(unittest.TestCase):
    def test_values_are_copied_and_null_or_missing_fields_are_not(self):
        net = network("land")
        report = quiet(apply_segment_attributes, net, {"s0": {"duration_hours": 5, "escort": False, "permit": None, "road_speed": 3, "other": "x"}})
        self.assertEqual(net["segments"][0], {"id": "s0", "mode": "land", "duration_hours": 5, "escort": False, "road_speed": 3})
        self.assertEqual(report["values_applied"], {"duration_hours": 1, "escort": 1, "road_speed": 1})
        self.assertEqual(report["segments_with_attributes"], 1)

    def test_fields_apply_only_to_their_modes(self):
        sample = {"bool": True, "transport": "roro", "text": "note"}
        everything = {name: sample.get(kind, 1) for name, (kind, _) in ATTRIBUTE_FIELDS.items()}
        net = network("land", "ferry", "shipping")
        report = quiet(apply_segment_attributes, net, {segment["id"]: dict(everything) for segment in net["segments"]})
        land, ferry, shipping = net["segments"]
        self.assertEqual(set(segment_attribute_values(land)), {"duration_hours", "duration_days", "escort", "permit", "road_speed", "unpaved", "is_open"})
        self.assertEqual(set(segment_attribute_values(ferry)), {"duration_hours", "duration_days", "driver_excluded", "bike_only", "passenger_only", "comment", "is_open", "port1", "port2"})
        self.assertEqual(set(segment_attribute_values(shipping)), {"duration_hours", "duration_days", "shipping_transport", "bike_only", "comment", "is_open", "port1", "port2"})
        self.assertEqual(len(report["ignored_not_applicable"]), 7 + 5 + 6)
        self.assertIn({"segment_id": "s1", "field": "escort", "mode": "ferry"}, report["ignored_not_applicable"])
        self.assertTrue(any("do not apply" in warning for warning in net["report"]["warnings"]))

    def test_is_open_zero_and_negative_values_are_copied(self):
        net = network("land", "ferry", "shipping")
        quiet(apply_segment_attributes, net, {"s0": {"is_open": 0}, "s1": {"is_open": -1}, "s2": {"is_open": 4}})
        self.assertEqual([segment["is_open"] for segment in net["segments"]], [0, -1, 4])

    def test_invalid_values_are_reported_and_not_copied(self):
        net = network("land")
        report = quiet(apply_segment_attributes, net, {"s0": {"duration_hours": "soon", "permit": True, "road_speed": 9}})
        self.assertEqual(segment_attribute_values(net["segments"][0]), {"permit": True})
        self.assertEqual([item["field"] for item in report["invalid_values"]], ["duration_hours", "road_speed"])

    def test_shipping_transport_takes_one_of_five_values(self):
        net = network("shipping", "shipping", "shipping", "shipping", "shipping", "shipping", "shipping")
        documents = {
            "s0": {"shipping_transport": "roro"}, "s1": {"shipping_transport": "container"},
            "s2": {"shipping_transport": "flight"}, "s3": {"shipping_transport": "truck"},
            "s4": {"shipping_transport": "boat"}, "s5": {"roro": True}, "s6": {"shipping_transport": "train"},
        }
        report = quiet(apply_segment_attributes, net, documents)
        self.assertEqual([segment.get("shipping_transport") for segment in net["segments"]],
                         ["roro", "container", "flight", "truck", None, None, "train"])
        self.assertEqual([item["segment_id"] for item in report["invalid_values"]], ["s4"])
        self.assertNotIn("roro", net["segments"][5], "The old roro field is no longer copied")

    def test_port_names_are_copied_as_non_empty_strings_for_maritime_segments(self):
        net = network("land", "ferry", "shipping")
        documents = {
            "s0": {"port1": "Land port"},
            "s1": {"port1": "  Port A ", "port2": "Port B"},
            "s2": {"port1": None, "port2": "Port D"},
        }
        report = quiet(apply_segment_attributes, net, documents)
        self.assertNotIn("port1", net["segments"][0])
        self.assertEqual(segment_attribute_values(net["segments"][1]), {"port1": "Port A", "port2": "Port B"})
        self.assertEqual(segment_attribute_values(net["segments"][2]), {"port2": "Port D"})
        self.assertEqual(report["ignored_not_applicable"], [{"segment_id": "s0", "field": "port1", "mode": "land"}])

    def test_bike_only_applies_to_ferry_and_shipping_only(self):
        net = network("land", "ferry", "shipping")
        report = quiet(apply_segment_attributes, net, {segment["id"]: {"bike_only": True} for segment in net["segments"]})
        self.assertEqual([segment.get("bike_only") for segment in net["segments"]], [None, True, True])
        self.assertEqual(report["ignored_not_applicable"], [{"segment_id": "s0", "field": "bike_only", "mode": "land"}])
        net = network("ferry")
        report = quiet(apply_segment_attributes, net, {"s0": {"bike_only": "yes"}})
        self.assertNotIn("bike_only", net["segments"][0])
        self.assertEqual([item["field"] for item in report["invalid_values"]], ["bike_only"])
    def test_segments_without_a_document_and_orphan_documents_are_reported(self):
        net = network("land", "land")
        report = quiet(apply_segment_attributes, net, {"s0": {"permit": True}, "gone": {"escort": True}, "gone-empty": {}})
        self.assertEqual((report["segments_with_document"], report["segments_without_document"]), (1, 1))
        self.assertEqual(report["orphan_documents_with_attributes"], ["gone"])  # a document without values is not a loss
        self.assertEqual(report["firestore_documents"], 3)
        self.assertTrue(any("not in this network" in warning for warning in net["report"]["warnings"]))

    def test_firestore_is_the_source_of_truth_on_a_rerun(self):
        net = network("land")
        quiet(apply_segment_attributes, net, {"s0": {"permit": True, "escort": True}})
        quiet(apply_segment_attributes, net, {"s0": {"permit": False}})
        self.assertEqual(segment_attribute_values(net["segments"][0]), {"permit": False})

    def test_values_survive_the_segmenter_json_output(self):
        net = build([route("a", [(-0.01, 0), (0.01, 0)])], tolerance=0)
        ids = [segment["id"] for segment in net["segments"]]
        quiet(apply_segment_attributes, net, {ids[0]: {"duration_days": 2, "unpaved": True}})
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "net.gpx"
            quiet(write_outputs, net, output)
            written = json.loads(output.with_suffix(".json").read_text())
        self.assertEqual(segment_attribute_values(written["segments"][0]), {"duration_days": 2, "unpaved": True})
        self.assertEqual(written["report"]["segment_attributes"]["values_applied"], {"duration_days": 1, "unpaved": 1})


class FetchTests(unittest.TestCase):
    def test_reads_only_the_attribute_fields_of_the_segment_collection(self):
        class Document:
            def __init__(self, id, data): self.id, self._data = id, data
            def to_dict(self): return self._data

        calls = []

        class Query:
            def select(self, fields): calls.append(("select", fields)); return self
            def stream(self): return iter([Document("a-b", {"permit": True}), Document("c-d", None)])

        class Client:
            project = "demo"
            def collection(self, name): calls.append(("collection", name)); return Query()

        documents = quiet(fetch_segment_documents, None, Client())
        self.assertEqual(documents, {"a-b": {"permit": True}, "c-d": {}})
        self.assertEqual(calls, [("collection", "segment"), ("select", list(ATTRIBUTE_FIELDS))])
        self.assertIn("port1", calls[1][1])
        self.assertIn("port2", calls[1][1])


if __name__ == "__main__":
    unittest.main()
