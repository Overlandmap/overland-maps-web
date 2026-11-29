// node scripts/test-trip-share.js
// Shared trip links: format, parsing, rejection of malformed links, and recalculation of a shared trip on a network.
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true })
const assert = require('node:assert/strict')
const { tripShareUrl, tripShareParams, parseTripShare, buildSharedTrip, sharedTripJson, serializeTripJson, parseTripJson,
  TRIP_SHARE_URL, TRIP_JSON_TYPE, TRIP_JSON_VERSION } = require('../src/lib/trip-share')
const { indexPlannerGraph } = require('../src/lib/route-planner')
const { prepareSegmentGeometry } = require('../src/lib/route-geometry')
const { DEFAULT_ROUTING_RESTRICTIONS } = require('../src/lib/routing-restrictions')

// Link format and round trip.
const trip = { name: 'Maroc – Été & co', waypoints: [[-6.8498129, 33.9715904], [-5.0, 34.0]], restrictions: { avoidUnsafe: false, avoidRestricted: true, excludeClosedBorders: false } }
const url = tripShareUrl(trip)
assert(url.startsWith(TRIP_SHARE_URL + '?'), 'Links use the /route/ prefix')
assert.equal(TRIP_SHARE_URL, 'https://www.overlandmap.ch/route/')
assert(url.includes('waypoints=-6.84981,33.97159;-5,34'), 'Coordinates are rounded to 5 decimals and written lng,lat')
assert.deepEqual(parseTripShare(url.slice(url.indexOf('?'))), { name: 'Maroc – Été & co', waypoints: [[-6.84981, 33.97159], [-5, 34]], restrictions: trip.restrictions })

// Portable JSON has named coordinate fields and carries no graph-derived data.
const document = sharedTripJson(trip)
assert.equal(document.type, TRIP_JSON_TYPE)
assert.equal(document.version, TRIP_JSON_VERSION)
assert.deepEqual(document.waypoints, [
  { longitude: -6.8498129, latitude: 33.9715904 },
  { longitude: -5, latitude: 34 }
])
assert.deepEqual(parseTripJson(serializeTripJson(trip)), trip)
assert.deepEqual(parseTripJson(document), trip)
for (const invalid of [
  'not json',
  { ...document, version: 2 },
  { ...document, extra: true },
  { ...document, waypoints: [] },
  { ...document, waypoints: [{ longitude: 181, latitude: 0 }] },
  { ...document, waypoints: [{ longitude: 0, latitude: 0, segmentId: 'web-only' }] },
  { ...document, routing: { ...document.routing, excludeClosedBorders: undefined } },
  { ...document, name: 'x'.repeat(121) }
]) assert.equal(parseTripJson(invalid), 'invalid')

// Flags missing from a link take the defaults; a plain /route/ page has no trip.
assert.deepEqual(parseTripShare('?waypoints=1,2'), { name: undefined, waypoints: [[1, 2]], restrictions: DEFAULT_ROUTING_RESTRICTIONS })
assert.equal(parseTripShare(''), null)
assert.equal(parseTripShare('?name=only-a-name'), null)

// Malformed links are rejected.
for (const search of [
  '?waypoints=', '?waypoints=1', '?waypoints=1,2,3', '?waypoints=a,2', '?waypoints=181,0', '?waypoints=0,91',
  '?waypoints=1,2&avoid_unsafe=yes', '?waypoints=1,2&exclude_closed=2',
  '?waypoints=' + Array.from({ length: 201 }, (_, i) => `${i % 90},1`).join(';'),
  '?waypoints=1,2&name=' + 'x'.repeat(121)
]) assert.equal(parseTripShare(search), 'invalid', search.slice(0, 60))

// Only trips with waypoints can be shared.
const route = { id: 'r', name: '  ', segmentIds: [], startNode: null, endNode: null }
assert.equal(tripShareParams(route), null)
assert.deepEqual(tripShareParams({ ...route, name: 'Loop', waypoints: [{ id: 'w', coordinate: [1, 2], segmentId: 's', segmentIndex: 0 }] }),
  { name: 'Loop', waypoints: [[1, 2]], restrictions: DEFAULT_ROUTING_RESTRICTIONS })

// Recalculation on a small network: "unsafe" is the short path, the detour avoids it.
const coordinates = {
  start: [[0, 0], [0, 1]], unsafe: [[0, 1], [0, 2]], 'detour-one': [[0, 1], [1, 1]], 'detour-two': [[1, 1], [1, 2]], finish: [[0, 2], [0, 3]]
}
const data = { archive_sha256: 'test', border_post_nodes: {}, segments: [
  { id: 'start', start_node: 'A', end_node: 'B', length_m: 1, overlanding: 3 },
  { id: 'unsafe', start_node: 'B', end_node: 'C', length_m: 1, overlanding: 1 },
  { id: 'detour-one', start_node: 'B', end_node: 'F', length_m: 10, overlanding: 3 },
  { id: 'detour-two', start_node: 'F', end_node: 'C', length_m: 10, overlanding: 3 },
  { id: 'finish', start_node: 'C', end_node: 'D', length_m: 1, overlanding: 3 }
] }
const graph = indexPlannerGraph(data)
const geometries = new Map(Object.entries(coordinates).map(([id, line]) => [id, prepareSegmentGeometry(line)]))
const shared = (waypoints, restrictions) => buildSharedTrip({ name: 'Shared', waypoints, restrictions }, graph, geometries, 'new-id', 'Route 1')

const allowUnsafe = shared([[0, 0.5], [0, 2.5]], { avoidUnsafe: false, avoidRestricted: true, excludeClosedBorders: true })
assert.deepEqual(allowUnsafe.segmentIds, ['start', 'unsafe', 'finish'])
assert.equal(allowUnsafe.name, 'Shared')
assert.equal(allowUnsafe.id, 'new-id')
assert.deepEqual(allowUnsafe.restrictions, { avoidUnsafe: false, avoidRestricted: true, excludeClosedBorders: true })
assert.equal(allowUnsafe.waypoints.length, 2, 'Both shared waypoints are kept')

const avoidUnsafe = shared([[0, 0.5], [0, 2.5]], { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true })
assert.deepEqual(avoidUnsafe.segmentIds, ['start', 'detour-one', 'detour-two', 'finish'], 'Restriction flags change the recalculated path')

// A waypoint on a segment the restrictions forbid cannot be recalculated.
assert.equal(shared([[0, 0.5], [0, 1.5]], { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true }), null)

console.log('Trip link format, parsing, rejection and recalculation checks passed')
