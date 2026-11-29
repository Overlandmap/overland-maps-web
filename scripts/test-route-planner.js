// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-route-planner.js
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { validateStyleMin, expression } = require('@maplibre/maplibre-gl-style-spec')
const { indexPlannerGraph, extendPlannedRoute, routeIsConnected, routeDistanceMetres, updateRouteDistances, migratePlannedRoutes } = require('../src/lib/route-planner')
const { closestRenderedSegment, syncPlanLayers, syncPartialPlanLayers, PLAN_PARTIAL_SOURCE } = require('../src/lib/plan-map')
const { RouteHistory } = require('../src/lib/route-history')
const { readPlannedRoutes, writePlannedRoutes, removePlannedRoute, PLANNED_ROUTES_KEY } = require('../src/lib/route-storage')

const graph = indexPlannerGraph({ segments: [
  { id: 'head', start_node: 'Z', end_node: 'A', length_m: 20 },
  { id: 'a', start_node: 'A', end_node: 'B', length_m: 10 },
  { id: 'b', start_node: 'B', end_node: 'C', length_m: 5 },
  { id: 'c', start_node: 'C', end_node: 'D', length_m: 5 },
  { id: 'long', start_node: 'B', end_node: 'D', length_m: 99 },
  { id: 'target', start_node: 'D', end_node: 'E', length_m: 10 },
  { id: 'reverse-target', start_node: 'F', end_node: 'D', length_m: 8 },
  { id: 'other', start_node: 'X', end_node: 'Y', length_m: 1 }
] })
const indexedPosts = indexPlannerGraph({ segments: [], border_post_nodes: { 'node-custom': 'post-id' } })
assert.equal(indexedPosts.borderPostNodes.get('node-custom'), 'post-id')
assert.throws(() => indexPlannerGraph({ segments: [], border_post_nodes: { 'node-custom': '' } }), /Invalid border-post/)
const empty = { id: 'r', name: 'Route', segmentIds: [], startNode: null, endNode: null }
const migratedGraph = indexPlannerGraph({ segments: [
  { id: 'hash-a', legacy_id: 'old-a', start_node: 'A', end_node: 'B', length_m: 10 },
  { id: 'hash-b', legacy_id: 'old-b', start_node: 'B', end_node: 'C', length_m: 5 }
] })
const legacyRoute = { ...empty, segmentIds: ['old-a', 'old-b'], startNode: 'A', endNode: 'C' }
assert.deepEqual(migratePlannedRoutes([legacyRoute], migratedGraph)[0].segmentIds, ['hash-a', 'hash-b'])
const incompleteRoute = { ...legacyRoute, segmentIds: ['old-a', 'missing'] }
assert.equal(migratePlannedRoutes([incompleteRoute], migratedGraph)[0], incompleteRoute)
const first = extendPlannedRoute(empty, 'a', graph)
assert.equal(routeDistanceMetres(first, graph), 10)
// A distant click selects the shorter B-C-D connection, not B-D.
const connectedFromFirst = extendPlannedRoute(first, 'target', graph)
assert.deepEqual(connectedFromFirst.segmentIds, ['a', 'b', 'c', 'target'])
assert.equal(connectedFromFirst.startNode, 'A')
assert.equal(connectedFromFirst.endNode, 'E')
assert.equal(routeDistanceMetres(connectedFromFirst, graph), 30)
assert(routeIsConnected(connectedFromFirst, graph))
const reversedTarget = extendPlannedRoute(first, 'reverse-target', graph)
assert.deepEqual(reversedTarget.segmentIds, ['a', 'b', 'c', 'reverse-target'])
assert.equal(reversedTarget.endNode, 'F')
const reverseFirst = extendPlannedRoute(extendPlannedRoute(empty, 'b', graph), 'head', graph)
assert.deepEqual(reverseFirst.segmentIds, ['b', 'a', 'head'])
assert.equal(reverseFirst.startNode, 'C')
assert.equal(reverseFirst.endNode, 'Z')
assert(routeIsConnected(reverseFirst, graph))
const second = extendPlannedRoute(first, 'b', graph)
assert.deepEqual(second.segmentIds, ['a', 'b'])
assert.equal(second.startNode, 'A')
assert.equal(second.endNode, 'C')
const extended = extendPlannedRoute(second, 'c', graph)
assert.deepEqual(extended.segmentIds, ['a', 'b', 'c'])
assert.equal(extended.endNode, 'D')
assert.equal(routeDistanceMetres(extended, graph), 20)
const prepended = extendPlannedRoute(extended, 'head', graph)
assert.deepEqual(prepended.segmentIds, ['head', 'a', 'b', 'c'])
assert.equal(prepended.startNode, 'Z')
assert.equal(prepended.endNode, 'D')
assert.equal(routeDistanceMetres(prepended, graph), 40)
const removedFirst = extendPlannedRoute(prepended, 'head', graph)
assert.deepEqual(removedFirst.segmentIds, ['a', 'b', 'c'])
assert.equal(removedFirst.startNode, 'A')
assert.equal(removedFirst.endNode, 'D')
assert.equal(routeDistanceMetres(removedFirst, graph), 20)
assert(routeIsConnected(removedFirst, graph))
assert.equal(extendPlannedRoute(prepended, 'other', graph), null)
const backtrack = extendPlannedRoute(prepended, 'a', graph)
assert.deepEqual(backtrack.segmentIds, ['head', 'a', 'b', 'c', 'c', 'b', 'a'])
assert(routeIsConnected(backtrack, graph))
assert.equal(routeDistanceMetres(backtrack, graph), 60)
const fromMiddle = extendPlannedRoute(second, 'target', graph)
assert.deepEqual(fromMiddle.segmentIds, ['a', 'b', 'c', 'target'])
assert.equal(routeDistanceMetres(fromMiddle, graph), 30)
const removed = extendPlannedRoute(prepended, 'c', graph)
assert.deepEqual(removed.segmentIds, ['head', 'a', 'b'])
assert.equal(removed.endNode, 'C')
assert.equal(routeDistanceMetres(removed, graph), 35)
assert(routeIsConnected(removed, graph))
assert.deepEqual(extendPlannedRoute(first, 'a', graph), empty)
const flipped = extendPlannedRoute(extendPlannedRoute(empty, 'b', graph), 'a', graph)
assert.deepEqual(flipped.segmentIds, ['b', 'a'])
assert.equal(flipped.startNode, 'C')
assert.equal(flipped.endNode, 'A')
const backToFirst = extendPlannedRoute(flipped, 'a', graph)
assert.deepEqual(backToFirst.segmentIds, ['b'])
const redirected = extendPlannedRoute(backToFirst, 'c', graph)
assert.deepEqual(redirected.segmentIds, ['b', 'c'])
assert.equal(redirected.startNode, 'B')
assert.equal(redirected.endNode, 'D')
assert(!routeIsConnected({ ...extended, endNode: 'X' }, graph))
assert.equal(routeDistanceMetres({ ...extended, segmentIds: ['missing'] }, graph), null)
const [withDistance, emptyWithDistance, stale] = updateRouteDistances(
  [extended, empty, { ...extended, id: 'bad', segmentIds: ['missing'], distance_m: 123 }], graph)
assert.equal(withDistance.distance_m, 20)
assert.equal(emptyWithDistance.distance_m, 0)
assert.equal(stale.distance_m, undefined)
assert.equal(updateRouteDistances([withDistance], graph)[0], withDistance)


const stored = new Map()
const storage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) }
assert.deepEqual(readPlannedRoutes(storage), [])
const secondRoute = { ...first, id: 'r2', name: 'Second route' }
assert.deepEqual(removePlannedRoute([extended, secondRoute], extended.id, extended.id), { routes: [secondRoute], activeId: 'r2' })
assert.deepEqual(removePlannedRoute([extended, secondRoute], extended.id, secondRoute.id), { routes: [extended], activeId: extended.id })
assert.deepEqual(removePlannedRoute([extended], extended.id, extended.id), { routes: [], activeId: null })
writePlannedRoutes(storage, removePlannedRoute([extended, secondRoute], extended.id, extended.id).routes)
assert.deepEqual(readPlannedRoutes(storage), [secondRoute])
writePlannedRoutes(storage, [extended])
assert.deepEqual(readPlannedRoutes(storage), [extended])
writePlannedRoutes(storage, [withDistance])
assert.equal(readPlannedRoutes(storage)[0].distance_m, 20)
const history = new RouteHistory()
history.record({ routes: [withDistance], activeId: withDistance.id }, 'segments')
history.record({ routes: [removedFirst], activeId: removedFirst.id }, 'delete')
assert.equal(history.canUndo, true)
assert.deepEqual(history.undo(), { routes: [removedFirst], activeId: removedFirst.id })
assert.deepEqual(history.undo(), { routes: [withDistance], activeId: withDistance.id })
assert.equal(history.canUndo, false)
history.record({ routes: [withDistance], activeId: withDistance.id }, 'rename:r')
history.record({ routes: [{ ...withDistance, name: 'Renamed' }], activeId: withDistance.id }, 'rename:r')
assert.deepEqual(history.undo(), { routes: [withDistance], activeId: withDistance.id })
assert.equal(history.canUndo, false)

stored.set(PLANNED_ROUTES_KEY, '{invalid')
assert.throws(() => readPlannedRoutes(storage))
assert.equal(stored.get(PLANNED_ROUTES_KEY), '{invalid')

const archiveGraph = JSON.parse(fs.readFileSync('public/routes.pmtiles.graph.json', 'utf8'))
const index = JSON.parse(fs.readFileSync('public/routes.pmtiles.tracks.json', 'utf8'))
assert.equal(archiveGraph.archive_sha256, index.archive_sha256)
assert.deepEqual(new Set(indexPlannerGraph(archiveGraph).segments.keys()),
  new Set(Object.values(index.tracks).flatMap(track => track.segment_ids)))

const features = [
  { properties: { id: 'line' }, geometry: { type: 'LineString', coordinates: [[0, 0], [100, 0]] } },
  { properties: { id: 'near' }, geometry: { type: 'Point', coordinates: [50, 9] } },
  { properties: { id: 'outside' }, geometry: { type: 'Point', coordinates: [50, 11] } }
]
const sources = { 'route-segments': { type: 'vector', url: 'pmtiles:///routes.pmtiles' } }, layers = []
const map = {
  getSource: id => id === PLAN_PARTIAL_SOURCE && sources[id] ? { setData: data => { sources[id].data = data } } : sources[id],
  addSource: (id, source) => { sources[id] = source },
  getLayer: id => layers.find(layer => layer.id === id) || (id === 'route-land' ? {} : undefined),
  project: ([x, y]) => ({ x, y }), queryRenderedFeatures: () => features,
  addLayer: layer => layers.push(layer), setFilter: (id, filter) => { map.getLayer(id).filter = filter },
  setLayoutProperty: (id, key, value) => { map.getLayer(id).layout[key] = value },
  setPaintProperty: (id, key, value) => { map.getLayer(id).paint[key] = value }, moveLayer: () => {}
}
assert.equal(closestRenderedSegment(map, 50, 1), 'line')
assert.equal(closestRenderedSegment(map, 50, 9), 'near')
assert.equal(closestRenderedSegment(map, 200, 200), 'line')
syncPlanLayers(map, ['a', 'b'], true)
assert.equal(map.getLayer('planned-route').paint['line-color'], '#ff0000')
assert.equal(map.getLayer('planned-route-casing').paint['line-color'], '#ffffff')
assert.equal(map.getLayer('planned-route-casing-points').paint['circle-color'], '#ffffff')
syncPlanLayers(map, ['a', 'b'], true, [], '#009944')
assert.equal(map.getLayer('planned-route').paint['line-color'], '#009944')
syncPlanLayers(map, ['a', 'b'], true)
const redWidth = expression.createExpression(map.getLayer('planned-route').paint['line-width']).value
assert.equal(redWidth.evaluate({ zoom: 5 }), 14)
assert.equal(redWidth.evaluate({ zoom: 10 }), 28)
assert.equal(map.getLayer('planned-route').layout.visibility, 'visible')
assert.deepEqual(validateStyleMin({ version: 8, sources, layers }), [])
syncPlanLayers(map, ['a', 'b'], true, ['a', 'b', 'missing'])
assert.equal(map.getLayer('planned-route-selected').paint['line-color'], '#facc15')
assert.deepEqual(map.getLayer('planned-route-selected').filter, ['in', ['get', 'id'], ['literal', ['a', 'b']]])
assert.deepEqual(validateStyleMin({ version: 8, sources, layers }), [])
const partial = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { id: 'a' }, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }] }
syncPartialPlanLayers(map, partial, true, ['a'])
assert.equal(sources[PLAN_PARTIAL_SOURCE].data, partial)
assert.equal(map.getLayer('planned-partial').paint['line-color'], '#ff0000')
assert.equal(map.getLayer('planned-partial-casing').paint['line-color'], '#ffffff')
assert.deepEqual(map.getLayer('planned-partial-selected').filter, ['in', ['get', 'id'], ['literal', ['a']]])
assert.deepEqual(validateStyleMin({ version: 8, sources, layers }), [])
syncPartialPlanLayers(map, { type: 'FeatureCollection', features: [] }, false, [])
assert.equal(map.getLayer('planned-partial').layout.visibility, 'none')
syncPlanLayers(map, [], false)
assert.equal(map.getLayer('planned-route').layout.visibility, 'none')
assert.equal(map.getLayer('planned-route-casing').layout.visibility, 'none')
assert.equal(map.getLayer('planned-route-selected').layout.visibility, 'none')
assert.deepEqual(map.getLayer('planned-route-selected').filter, ['in', ['get', 'id'], ['literal', []]])
assert.deepEqual(validateStyleMin({ version: 8, sources, layers }), [])
console.log('Routing, archive graph, ten-pixel selection and plan overlay checks passed')
