// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-waypoint-routing.js
const assert = require('node:assert/strict')
const { indexPlannerGraph, routeIsConnected, routeDistanceMetres } = require('../src/lib/route-planner')
const { editRouteWaypoint, removeRouteWaypoint, trimRouteSegment, initializeRouteWaypoints } = require('../src/lib/waypoint-routing')
const { readPlannedRoutes, writePlannedRoutes } = require('../src/lib/route-storage')
const { RouteHistory } = require('../src/lib/route-history')

const edge = (id, from, to, length, start, end) => ({ id, start_node: from, end_node: to, length_m: length,
  start_coordinate: start, end_coordinate: end })
const graph = indexPlannerGraph({ segments: [
  edge('a', 'A', 'B', 10, [0, 0], [1, 0]), edge('b', 'B', 'C', 5, [1, 0], [2, 0]),
  edge('c', 'C', 'D', 5, [2, 0], [3, 0]), edge('d', 'D', 'E', 10, [3, 0], [4, 0]),
  edge('long', 'B', 'D', 99, [1, 0], [3, 0]), edge('spur', 'C', 'F', 2, [2, 0], [2, 1]),
  edge('g', 'F', 'G', 3, [2, 1], [2, 2]), edge('h', 'E', 'H', 4, [4, 0], [5, 0]),
  edge('other', 'X', 'Y', 1, [10, 0], [11, 0])
] })
const empty = { id: 'r', name: 'Route', segmentIds: [], startNode: null, endNode: null, waypoints: [] }
const edit = (route, type, waypointId, segmentId, coordinate = [0.5, 0.001], segmentIndex) =>
  editRouteWaypoint(route, { type, waypointId, segmentId, coordinate, segmentIndex }, graph)
const check = (route, ids) => {
  assert(route, 'Expected a route')
  assert.deepEqual(route.segmentIds, ids)
  assert(routeIsConnected(route, graph))
  for (const point of route.waypoints) assert.equal(route.segmentIds[point.segmentIndex], point.segmentId)
}
const first = edit(empty, 'append', 'w1', 'a')
check(first, ['a'])
assert.deepEqual(first.waypoints[0].coordinate, [0.5, 0.001], 'Keep the clicked coordinate rather than snapping the flag')
const second = edit(first, 'append', 'w2', 'd', [3.5, 0.001])
check(second, ['a', 'b', 'c', 'd'])
assert.deepEqual(second.waypoints.map(point => point.segmentIndex), [0, 3])
const third = edit(second, 'append', 'w3', 'h', [4.5, 0.001])
check(third, ['a', 'b', 'c', 'd', 'h'])
check(edit(third, 'move', 'w3', 'spur', [2, 0.5]), ['a', 'b', 'c', 'd', 'd', 'c', 'spur'])
check(edit(third, 'move', 'w2', 'spur', [2, 0.5]), ['a', 'b', 'spur', 'spur', 'c', 'd', 'h'])
check(edit(third, 'move', 'w1', 'g', [2, 1.5]), ['g', 'spur', 'c', 'd', 'h'])
const inserted = edit(third, 'insert', 'inserted', 'spur', [2, 0.5], 1)
check(inserted, ['a', 'b', 'spur', 'spur', 'c', 'd', 'h'])
assert.deepEqual(inserted.waypoints.map(point => point.id), ['w1', 'inserted', 'w2', 'w3'])
assert.equal(edit(third, 'move', 'w2', 'other'), null)
assert.equal(edit(third, 'append', 'bad', 'other'), null)
check(third, ['a', 'b', 'c', 'd', 'h']) // Failed previews never mutate the saved route.
check(removeRouteWaypoint(third, 'w2', graph), ['a', 'b', 'c', 'd', 'h'])
check(removeRouteWaypoint(third, 'w1', graph), ['d', 'h'])
check(removeRouteWaypoint(third, 'w3', graph), ['a', 'b', 'c', 'd'])
check(removeRouteWaypoint(first, 'w1', graph), [])
const trimmed = trimRouteSegment(third, 'start', graph)
check(trimmed, ['b', 'c', 'd', 'h'])
assert.deepEqual(trimmed.waypoints[0].coordinate, [1, 0])
assert.equal(trimmed.waypoints[0].segmentId, 'b')
check(trimRouteSegment(third, 'end', graph), ['a', 'b', 'c', 'd'])
check(trimRouteSegment(first, 'start', graph), [])
const sameSegment = edit(first, 'append', 'same', 'a', [0.6, 0])
check(sameSegment, ['a'])
assert.equal(sameSegment.waypoints.length, 2)
check(removeRouteWaypoint(sameSegment, 'w1', graph), ['a'])

// Direction is established by the second waypoint, including reversing the first edge.
const backwards = edit(edit(empty, 'append', 'p1', 'd'), 'append', 'p2', 'a')
check(backwards, ['d', 'c', 'b', 'a'])
assert.equal(backwards.startNode, 'E')
assert.equal(backwards.endNode, 'A')

// Preserve a deliberately longer unaffected leg instead of optimizing the entire route.
const detour = { ...third, segmentIds: ['a', 'long', 'd', 'h'],
  waypoints: third.waypoints.map((point, index) => ({ ...point, segmentIndex: [0, 2, 3][index] })) }
check(edit(detour, 'move', 'w3', 'spur'), ['a', 'long', 'd', 'd', 'c', 'spur'])
const legacy = { ...detour, waypoints: undefined }
const upgraded = initializeRouteWaypoints(legacy, graph)
assert.deepEqual(upgraded.segmentIds, legacy.segmentIds)
assert.deepEqual(upgraded.waypoints.map(point => point.segmentIndex), [0, 3])

const storage = { value: null, getItem() { return this.value }, setItem(_, value) { this.value = value } }
writePlannedRoutes(storage, [inserted])
assert.deepEqual(readPlannedRoutes(storage), [inserted])
storage.value = JSON.stringify([{ ...inserted, waypoints: [{ ...inserted.waypoints[0], segmentIndex: 999 }] }])
assert.throws(() => readPlannedRoutes(storage), /Invalid saved routes/)
const history = new RouteHistory()
history.record({ routes: [third], activeId: third.id }, 'drag')
assert.deepEqual(history.undo().routes[0], third)
assert.equal(routeDistanceMetres(inserted, graph), 38)
console.log('Waypoint append, direction, drag, insertion, removal, trimming, legacy storage and undo checks passed')
