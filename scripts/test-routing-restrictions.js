// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-routing-restrictions.js
const assert = require('node:assert/strict')
const { indexPlannerGraph, routeIsConnected } = require('../src/lib/route-planner')
const { editRouteWaypoint, replanWithRestrictions, removeRouteWaypoint } = require('../src/lib/waypoint-routing')
const { blockedCountryReason, borderPostBlocksRouting, segmentBlocksRouting, segmentAllowed, DEFAULT_ROUTING_RESTRICTIONS, routeAllowed } = require('../src/lib/routing-restrictions')
const { planRoutingLabels } = require('../src/lib/plan-routing-i18n')
const { SUPPORTED_LANGUAGES } = require('../src/lib/i18n')
const { planLabels } = require('../src/lib/plan-i18n')

const safe = DEFAULT_ROUTING_RESTRICTIONS
for (const value of [0, 1, 4, '0', '1', '4']) assert.equal(borderPostBlocksRouting(value), true)
for (const value of [2, 3, -1, null, undefined, '', 'unknown', false]) assert.equal(borderPostBlocksRouting(value), false)
const all = { avoidUnsafe: false, avoidRestricted: false }
const allowUnsafe = { avoidUnsafe: false, avoidRestricted: true }
const allowRestricted = { avoidUnsafe: true, avoidRestricted: false }
const edge = (id, start_node, end_node, length_m, overlanding) => ({ id, start_node, end_node, length_m, overlanding })
const graph = indexPlannerGraph({ segments: [
  edge('start', 'A', 'B', 1, 3), edge('finish', 'D', 'E', 1, 3),
  edge('unsafe', 'B', 'C', 1, 1), edge('forbidden', 'C', 'D', 1, 0),
  edge('restricted', 'B', 'D', 5, 2), edge('safe-one', 'B', 'F', 10, 3), edge('safe-two', 'F', 'D', 10, 3)
] })
const empty = { id: 'r', name: 'Trip', segmentIds: [], startNode: null, endNode: null, waypoints: [] }
const edit = (route, id, segment, filters) => editRouteWaypoint(route, {
  type: 'append', waypointId: id, segmentId: segment, coordinate: [0, 0]
}, graph, filters)
const first = edit(empty, 'w1', 'start', safe)
const route = edit(first, 'w2', 'finish', safe)
assert.deepEqual(route.segmentIds, ['start', 'safe-one', 'safe-two', 'finish'])
assert(routeIsConnected(route, graph))
assert.deepEqual(edit(first, 'w2', 'finish', allowUnsafe).segmentIds, ['start', 'unsafe', 'forbidden', 'finish'])
assert.deepEqual(edit(first, 'w2', 'finish', allowRestricted).segmentIds, ['start', 'restricted', 'finish'])
assert.equal(edit(first, 'bad', 'unsafe', safe), null)
assert.equal(edit(empty, 'bad', 'forbidden', safe), null)
assert.equal(edit(empty, 'bad', 'restricted', safe), null)
assert(edit(empty, 'ok', 'forbidden', allowUnsafe))
assert(edit(empty, 'ok', 'restricted', allowRestricted))
assert.equal(blockedCountryReason({ overlanding: 0 }, safe), 'forbidden')
assert.equal(blockedCountryReason({ overlanding: 1 }, safe), 'unsafe')
assert.equal(blockedCountryReason({ overlanding: 2 }, safe), 'restricted')
assert.equal(blockedCountryReason({ overlanding: 3 }, safe), null)
assert.equal(blockedCountryReason({ countries: [] }, safe), null)
const mixed = { countries: ['BAD', 'LIMITED'], overlanding: 0 }
const statuses = new Map([['BAD', 0], ['LIMITED', 2]])
assert.equal(blockedCountryReason(mixed, allowUnsafe, statuses), 'restricted')
assert.equal(blockedCountryReason(mixed, allowRestricted, statuses), 'forbidden')
assert.equal(blockedCountryReason(mixed, all, statuses), null)
assert.equal(blockedCountryReason({ countries: ['NOW_OPEN'], overlanding: 1 }, safe, new Map([['NOW_OPEN', 3]])), null)

const unsafeRoute = edit(first, 'w2', 'finish', all)
assert.deepEqual(replanWithRestrictions(unsafeRoute, graph, safe).segmentIds, route.segmentIds)
// Reusing an existing leg cannot preserve a now-excluded shortcut.
assert.deepEqual(edit(unsafeRoute, 'same-finish', 'finish', safe).segmentIds, route.segmentIds)
const forbiddenAnchor = edit(empty, 'w1', 'forbidden', all)
assert.equal(replanWithRestrictions(forbiddenAnchor, graph, safe), null)
assert.deepEqual(removeRouteWaypoint(forbiddenAnchor, 'w1', graph, safe).segmentIds, [])
assert.deepEqual(forbiddenAnchor.segmentIds, ['forbidden'], 'A failed replan must preserve the saved trip')
const onlyUnsafe = indexPlannerGraph({ segments: [edge('a', 'A', 'B', 1, 3), edge('bad', 'B', 'C', 1, 0), edge('c', 'C', 'D', 1, 3)] })
const one = editRouteWaypoint(empty, { type: 'append', waypointId: 'one', segmentId: 'a', coordinate: [0, 0] }, onlyUnsafe, safe)
assert.equal(editRouteWaypoint(one, { type: 'append', waypointId: 'two', segmentId: 'c', coordinate: [0, 0] }, onlyUnsafe, safe), null)
const borderGraph = indexPlannerGraph({ segments: [edge('a', 'S', 'X', 1, 3), edge('b', 'X', 'T', 1, 3),
  edge('d1', 'S', 'Y', 5, 3), edge('d2', 'Y', 'T', 5, 3), edge('c', 'T', 'E', 1, 3)] })
borderGraph.closedBorderNodes = new Set(['X'])
const borderOff = { ...safe, excludeClosedBorders: false }
const borderOn = { ...safe, excludeClosedBorders: true }
const addBorder = (r, id, segment, filters) => editRouteWaypoint(r, { type: 'append', waypointId: id, segmentId: segment, coordinate: [0, 0] }, borderGraph, filters)
const borderStart = addBorder(empty, 'first', 'a', borderOff)
const crossing = addBorder(borderStart, 'last', 'c', borderOff)
assert.deepEqual(crossing.segmentIds, ['a', 'b', 'c'])
assert.equal(routeAllowed(crossing, borderGraph, borderOn), false)
const detour = replanWithRestrictions(crossing, borderGraph, borderOn)
assert.deepEqual(detour.segmentIds, ['a', 'd1', 'd2', 'c'])
assert.equal(routeAllowed(detour, borderGraph, borderOn), true)
assert.deepEqual(replanWithRestrictions(detour, borderGraph, borderOff).segmentIds, ['a', 'b', 'c'])
const isolated = indexPlannerGraph({ segments: [edge('a', 'S', 'X', 1, 3), edge('b', 'X', 'T', 1, 3)] })
isolated.closedBorderNodes = new Set(['X'])
const a = editRouteWaypoint(empty, { type: 'append', waypointId: 'a', segmentId: 'a', coordinate: [0, 0] }, isolated, borderOn)
assert(a, 'A segment incident to a closed border remains selectable')
assert.equal(editRouteWaypoint(a, { type: 'append', waypointId: 'b', segmentId: 'b', coordinate: [0, 0] }, isolated, borderOn), null)
// Closed (0) and bilateral (1) segments, like border posts, are refused only while the flag is on.
for (const value of [0, 1, 4]) assert.equal(segmentBlocksRouting({ is_open: value }), true)
for (const value of [2, 3, -1, undefined, null]) assert.equal(segmentBlocksRouting({ is_open: value }), false)
const segEdge = (id, start_node, end_node, length_m, is_open) => ({ id, start_node, end_node, length_m, overlanding: 3, ...(is_open === undefined ? {} : { is_open }) })
const closedGraph = indexPlannerGraph({ segments: [
  segEdge('a', 'S', 'X', 1), segEdge('c', 'T', 'E', 1),
  segEdge('shortcut-closed', 'X', 'T', 1, 0), segEdge('shortcut-bilateral', 'X', 'T', 2, 1),
  segEdge('detour-1', 'X', 'Y', 5, 2), segEdge('detour-2', 'Y', 'T', 5)
] })
const flagOn = { ...safe, excludeClosedBorders: true }
const flagOff = { ...safe, excludeClosedBorders: false }
const addClosed = (r, id, segment, filters) => editRouteWaypoint(r, { type: 'append', waypointId: id, segmentId: segment, coordinate: [0, 0] }, closedGraph, filters)
assert.equal(segmentAllowed(closedGraph, 'shortcut-closed', flagOn), false)
assert.equal(segmentAllowed(closedGraph, 'shortcut-bilateral', flagOn), false)
assert.equal(segmentAllowed(closedGraph, 'detour-1', flagOn), true, 'is_open 2 stays usable')
assert.equal(segmentAllowed(closedGraph, 'a', flagOn), true, 'A segment without is_open stays usable')
assert.equal(segmentAllowed(closedGraph, 'shortcut-closed', flagOff), true)
const closedStart = addClosed(empty, 'first', 'a', flagOn)
const viaDetour = addClosed(closedStart, 'last', 'c', flagOn)
assert.deepEqual(viaDetour.segmentIds, ['a', 'detour-1', 'detour-2', 'c'], 'Routing detours around closed and bilateral segments')
const viaShortcut = addClosed(closedStart, 'last', 'c', flagOff)
assert.deepEqual(viaShortcut.segmentIds, ['a', 'shortcut-closed', 'c'], 'With the flag off the closed segment is used')
assert.equal(routeAllowed(viaShortcut, closedGraph, flagOn), false)
assert.equal(routeAllowed(viaShortcut, closedGraph, flagOff), true)
assert.deepEqual(replanWithRestrictions(viaShortcut, closedGraph, flagOn).segmentIds, ['a', 'detour-1', 'detour-2', 'c'])
assert.deepEqual(replanWithRestrictions(viaDetour, closedGraph, flagOff).segmentIds, ['a', 'shortcut-closed', 'c'])
assert.equal(addClosed(empty, 'bad', 'shortcut-closed', flagOn), null, 'A closed segment cannot be picked while the flag is on')
assert(addClosed(empty, 'ok', 'shortcut-closed', flagOff), 'A closed segment can be picked when the flag is off')
const noDetour = indexPlannerGraph({ segments: [segEdge('a', 'S', 'X', 1), segEdge('only', 'X', 'T', 1, 0), segEdge('c', 'T', 'E', 1)] })
const noDetourStart = editRouteWaypoint(empty, { type: 'append', waypointId: 'p', segmentId: 'a', coordinate: [0, 0] }, noDetour, flagOn)
assert.equal(editRouteWaypoint(noDetourStart, { type: 'append', waypointId: 'q', segmentId: 'c', coordinate: [0, 0] }, noDetour, flagOn), null)
assert(editRouteWaypoint(noDetourStart, { type: 'append', waypointId: 'q', segmentId: 'c', coordinate: [0, 0] }, noDetour, flagOff))
assert.equal(planRoutingLabels('en').closedBorders, 'Exclude closed and bilateral')
for (const { code } of SUPPORTED_LANGUAGES) assert(planRoutingLabels(code).closedBordersHint.length > 0 && planRoutingLabels(code).closedBorders.length > 0)
assert.equal(planLabels('en').mode, 'Plan your overland trip')
for (const { code } of SUPPORTED_LANGUAGES) {
  const labels = planRoutingLabels(code)
  for (const value of Object.values(labels)) {
    if (typeof value === 'string') assert(value.length > 0)
    else for (const reason of ['unsafe', 'restricted', 'forbidden']) assert(value[reason]?.length > 0)
  }
}
console.log('Default country exclusions, safe detours, mixed-country filters, replanning, blocked anchors and localized prompt checks passed')
