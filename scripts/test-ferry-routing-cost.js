// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-ferry-routing-cost.js
const assert = require('node:assert/strict')
const { indexPlannerGraph, extendPlannedRoute, routeDistanceMetres } = require('../src/lib/route-planner')
const { editRouteWaypoint } = require('../src/lib/waypoint-routing')
const { writePlannedRoutes, readPlannedRoutes } = require('../src/lib/route-storage')
const empty = { id: 'trip', name: 'Trip', segmentIds: [], waypoints: [], startNode: null, endNode: null }
const edge = (id, from, to, length_m, mode = 'land') => ({ id, start_node: from, end_node: to, length_m, mode })
function route(ferryLength, mode = 'ferry') {
  const graph = indexPlannerGraph({ segments: [
    edge('start', 'A', 'B', 1), edge('finish', 'D', 'E', 1),
    edge('boat', 'B', 'D', ferryLength, mode), edge('land-one', 'B', 'C', 50), edge('land-two', 'C', 'D', 50)
  ] })
  const edit = (source, id, segmentId) => editRouteWaypoint(source, { type: 'append', waypointId: id, segmentId, coordinate: [0, 0] }, graph)
  const first = edit(empty, 'first', 'start')
  const result = edit(first, 'last', 'finish')
  const legacy = extendPlannedRoute(extendPlannedRoute(empty, 'start', graph), 'finish', graph)
  assert.deepEqual(legacy.segmentIds, result.segmentIds)
  return { result, graph, edit, first }
}
assert.deepEqual(route(60).result.segmentIds, ['start', 'land-one', 'land-two', 'finish'], 'Prefer 100 m of land over a 60 m ferry costing 120 m')
const shortFerry = route(40)
assert.deepEqual(shortFerry.result.segmentIds, ['start', 'boat', 'finish'], 'A sufficiently shorter ferry remains available')
assert.equal(shortFerry.result.distance_m, 42)
assert.equal(routeDistanceMetres(shortFerry.result, shortFerry.graph), 42)
assert.equal(shortFerry.graph.segments.get('boat').length_m, 40)
assert.deepEqual(route(40, 'shipping').result.segmentIds, ['start', 'land-one', 'land-two', 'finish'], 'Prefer 100 m of land over shipping costing 120 m')
const shortShipping = route(30, 'shipping')
assert.deepEqual(shortShipping.result.segmentIds, ['start', 'boat', 'finish'], 'A sufficiently shorter shipping segment remains available')
assert.equal(shortShipping.result.distance_m, 32, 'Shipping distances remain physical distances')
const requiredFerry = route(60)
const explicit = requiredFerry.edit(requiredFerry.first, 'boat-waypoint', 'boat')
assert.deepEqual(explicit.segmentIds, ['start', 'boat'])
assert.equal(explicit.distance_m, 61, 'A ferry explicitly selected as a waypoint is still traversed, with its actual distance')
const graph = indexPlannerGraph({ segments: [
  edge('start', 'S', 'T', 1), edge('target', 'D', 'E', 1), edge('water', 'T', 'D', 60, 'ferry'), edge('road', 'T', 'E', 100)
] })
const first = editRouteWaypoint(empty, { type: 'append', waypointId: 'a', segmentId: 'start', coordinate: [0, 0] }, graph)
const oriented = editRouteWaypoint(first, { type: 'append', waypointId: 'b', segmentId: 'target', coordinate: [0, 0] }, graph)
assert.deepEqual(oriented.segmentIds, ['start', 'road', 'target'], 'Compare waypoint travel directions using weighted costs too')
assert.equal(oriented.endNode, 'D')
assert.equal(oriented.distance_m, 102)
let stored
const storage = { setItem: (_, value) => { stored = value }, getItem: () => stored }
writePlannedRoutes(storage, [shortFerry.result])
assert.equal(readPlannedRoutes(storage)[0].distance_m, 42, 'Persist physical distance rather than the ferry penalty')
console.log('Ferry penalties, land alternatives, waypoint direction, explicit ferry selection and actual saved distances checks passed')
