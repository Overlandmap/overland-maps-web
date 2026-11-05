import unittest
from join_international_borders import join_features


def feature(points, way, a='AA', b='BB', name_a='A', name_b='B'):
    return {'type': 'Feature', 'properties': {'iso_a': a, 'iso_b': b, 'country_a': name_a, 'country_b': name_b, 'osm_way_id': way},
            'geometry': {'type': 'LineString', 'coordinates': points}}


class JoinBordersTests(unittest.TestCase):
    def test_reversed_country_order_and_geometry_are_joined(self):
        data = [feature([[0, 0], [1, 0]], 1), feature([[2, 0], [1, 0]], 2, 'BB', 'AA', 'B', 'A')]
        result, stats = join_features(data)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['geometry']['coordinates'], [[0, 0], [1, 0], [2, 0]])
        self.assertEqual(result[0]['properties']['osm_way_ids'], ['1', '2'])
        self.assertEqual(stats['output_lines'], 1)

    def test_branch_is_one_feature_without_retracing_edges(self):
        data = [feature([[0, 0], [1, 0]], 1), feature([[1, 0], [2, 0]], 2), feature([[1, 0], [1, 1]], 3)]
        result, stats = join_features(data)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['geometry']['type'], 'MultiLineString')
        self.assertEqual(stats['branched_components'], 1)
        self.assertEqual(sum(len(line) - 1 for line in result[0]['geometry']['coordinates']), 3)

    def test_different_country_pairs_and_missing_codes_stay_distinct(self):
        data = [feature([[0, 0], [1, 0]], 1), feature([[1, 0], [2, 0]], 2, 'AA', 'CC', 'A', 'C'),
                feature([[1, 0], [2, 0]], 3, 'AA', '', 'A', 'Disputed')]
        self.assertEqual(len(join_features(data)[0]), 3)

    def test_cycle_and_duplicate_lines_preserve_each_source_edge(self):
        data = [feature([[0, 0], [1, 0]], 1), feature([[1, 0], [0, 0]], 2)]
        result, _ = join_features(data)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['geometry']['coordinates'], [[0, 0], [1, 0], [0, 0]])


if __name__ == '__main__':
    unittest.main()
