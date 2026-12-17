import base64
import gzip
import json
import unittest

from create_routing_graph import create_graph


class RoutingGraphTests(unittest.TestCase):
    def fixture(self):
        segment = {'id': 's', 'coordinates': [[1, 2], [1.1, 2.1]], 'mode': 'land', 'countries': ['AAA'],
                   'length_m': 100, 'start_node': 'a', 'end_node': 'b'}
        nodes = [{'id': 'a', 'coordinate': [1, 2], 'connections': [{'segment_id': 's', 'end': 'start'}]},
                 {'id': 'b', 'coordinate': [1.1001, 2.1], 'connections': [{'segment_id': 's', 'end': 'end'}]}]
        route = {'id': 'r', 'name': 'Example', 'parts': [{'segments': [{'segment_id': 's', 'direction': 'reverse'}]}]}
        return {'segments': [segment], 'nodes': nodes, 'routes': [route]}

    def test_geometry_is_lossless_and_directions_connect_both_ends(self):
        source = self.fixture()
        source['segments'][0]['overlanding'] = 0
        graph = create_graph(source, '1234567890' * 7, [])
        edge = graph['segments'][0]
        self.assertEqual(json.loads(gzip.decompress(base64.b64decode(''.join(edge['geometry_chunks'])))), source['segments'][0]['coordinates'])
        self.assertEqual(edge['data']['directionality'], 'unknown')
        self.assertEqual(edge['data']['overlanding'], 0)
        self.assertEqual(edge['data']['country'], 'AAA')
        self.assertNotIn('countries', edge['data'])
        self.assertEqual(graph['nodes'][0]['data']['geohash'], 's02equ0')
        self.assertEqual(edge['data']['observed_directions'], ['reverse'])
        self.assertGreater(edge['data']['end_connector_m'], 1)
        self.assertGreater(edge['data']['routing_length_m'], edge['data']['length_m'])
        self.assertEqual(graph['nodes'][0]['data']['connections'][0]['direction'], 'forward')
        self.assertEqual(graph['nodes'][1]['data']['connections'][0]['direction'], 'reverse')
        self.assertEqual(graph['nodes'][1]['data']['connections'][0]['other_node_id'], 'a')

    def test_segment_attributes_are_kept_so_uploading_does_not_erase_them(self):
        source = self.fixture()
        source['segments'][0].update(duration_hours=12, escort=False, road_speed=3, shipping_transport=None, is_open=0)
        data = create_graph(source, '1234567890' * 7, [])['segments'][0]['data']
        self.assertEqual((data['duration_hours'], data['escort'], data['road_speed'], data['is_open']), (12, False, 3, 0))
        for absent in ('shipping_transport', 'permit', 'duration_days', 'unpaved', 'driver_excluded', 'bike_only', 'passenger_only'):
            self.assertNotIn(absent, data)

    def test_inconsistent_connections_are_rejected(self):
        source = self.fixture()
        source['nodes'][0]['connections'] = []
        with self.assertRaisesRegex(ValueError, 'connections do not match'):
            create_graph(source, '1234567890' * 7, [])

    def test_report_must_match_source(self):
        with self.assertRaisesRegex(ValueError, 'different network'):
            create_graph(self.fixture(), 'abc', [], {'input_network': {'sha256': 'other'}})

    def test_port_names_are_copied_from_firestore_attributes_not_tile_enrichment(self):
        source = self.fixture()
        source['segments'][0].update(mode='shipping', port1='Firestore port A', port2='Firestore port B')
        data = create_graph(source, 'abc', [])['segments'][0]['data']
        self.assertEqual((data['port1'], data['port2']), ('Firestore port A', 'Firestore port B'))

        source['segments'][0].update(port1=None, port2=None)
        data = create_graph(source, 'abc', [])['segments'][0]['data']
        self.assertNotIn('port1', data)
        self.assertNotIn('port2', data)

    def test_node_can_reference_a_border_post_without_changing_its_identity(self):
        source = self.fixture()
        source['nodes'][0]['border_post_id'] = 'post-id'
        posts = [{'properties': {'id': 'post-id', 'name': 'Crossing', 'is_open': 2}}]
        graph = create_graph(source, '1234567890' * 7, posts)
        node = graph['nodes'][0]
        self.assertEqual(node['id'], 'a')
        self.assertEqual(node['data']['border_post_id'], 'post-id')
        self.assertEqual(node['data']['location'], {'longitude': 1, 'latitude': 2})
        self.assertEqual(graph['segments'][0]['data']['start_node_id'], 'a')


if __name__ == '__main__':
    unittest.main()
