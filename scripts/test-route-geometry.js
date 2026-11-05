// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-route-geometry.js
const assert = require('node:assert/strict')
const { indexPlannerGraph } = require('../src/lib/route-planner')
const { prepareSegmentGeometry, projectOntoSegment, trimRouteGeometry, fullRouteGeometry, displayGeometryKey, RouteGeometryStore } = require('../src/lib/route-geometry')
const { editRouteWaypoint, replanRouteEndpoints } = require('../src/lib/waypoint-routing')
const { savedRouteFeatures } = require('../src/hooks/useSavedRouteOverlay')
const graph = indexPlannerGraph({ segments: [
  { id: 'a', start_node: 'A', end_node: 'B', length_m: 2000 },
  { id: 'b', start_node: 'B', end_node: 'C', length_m: 1000 }
] })
const a = prepareSegmentGeometry([[0, 0], [1, 0], [2, 0]])
const b = prepareSegmentGeometry([[2, 0], [3, 0]])
const geometries = new Map([['a', a], ['b', b]])
const point = projectOntoSegment(a, [0.5, 0.1])
assert.deepEqual(point.coordinate, [0.5, 0])
assert.equal(point.index, 0)
const close = (actual, expected) => assert(Math.abs(actual - expected) < 0.01, `${actual} != ${expected}`)
const wp = (id, segmentId, segmentIndex, coordinate, direction = 'forward') => ({ id, segmentId, segmentIndex, coordinate, direction })
const forward = { id: 'r', name: 'Trip', segmentIds: ['a', 'b'], startNode: 'A', endNode: 'C',
  waypoints: [wp('start', 'a', 0, [0.5, 0.1]), wp('end', 'b', 1, [2.25, -0.1])] }
const trimmed = trimRouteGeometry(forward, graph, geometries)
assert.deepEqual(trimmed.fullSegmentIds, [])
assert.deepEqual(trimmed.features.features.map(feature => feature.geometry.coordinates), [[[0.5, 0], [1, 0], [2, 0]], [[2, 0], [2.25, 0]]])
close(trimmed.lengths[0], 1500); close(trimmed.lengths[1], 250); close(trimmed.distance_m, 1750)
const reverse = { ...forward, segmentIds: ['b', 'a'], startNode: 'C', endNode: 'A',
  waypoints: [wp('start', 'b', 0, [2.75, 0], 'reverse'), wp('end', 'a', 1, [0.5, 0], 'reverse')] }
const reverseTrimmed = trimRouteGeometry(reverse, graph, geometries)
assert.deepEqual(reverseTrimmed.features.features.map(feature => feature.geometry.coordinates), [[[2.75, 0], [2, 0]], [[2, 0], [1, 0], [0.5, 0]]])
close(reverseTrimmed.distance_m, 2250)
const same = { ...forward, segmentIds: ['a'], endNode: 'B',
  waypoints: [wp('start', 'a', 0, [0.5, 0]), wp('end', 'a', 0, [1.5, 0])] }
const sameTrimmed = trimRouteGeometry(same, graph, geometries)
assert.deepEqual(sameTrimmed.features.features[0].geometry.coordinates, [[0.5, 0], [1, 0], [1.5, 0]])
close(sameTrimmed.distance_m, 1000)
const one = trimRouteGeometry({ ...same, waypoints: [same.waypoints[0]] }, graph, geometries)
assert.equal(one.distance_m, 0)
assert.equal(one.features.features[0].geometry.type, 'Point')
const reversedSame = trimRouteGeometry({ ...same, waypoints: [...same.waypoints].reverse() }, graph, geometries)
assert.deepEqual(reversedSame.features.features[0].geometry.coordinates, [[1.5, 0], [1, 0], [0.5, 0]])
const repeated = { ...forward, segmentIds: ['a', 'a', 'a'], startNode: 'A', endNode: 'B',
  waypoints: [wp('start', 'a', 0, [0.5, 0]), wp('end', 'a', 2, [1.5, 0])] }
const repeatedTrimmed = trimRouteGeometry(repeated, graph, geometries)
assert.deepEqual(repeatedTrimmed.fullSegmentIds, ['a'], 'A full interior traversal of an endpoint segment must remain visible')
close(repeatedTrimmed.distance_m, 5000)
const repeatedFull = fullRouteGeometry(repeated, graph, geometries)
assert.deepEqual(repeatedFull.features.map(f => f.geometry.coordinates), [[[0.5, 0], [1, 0], [2, 0]], [[2, 0], [1, 0], [0, 0]], [[0, 0], [1, 0], [1.5, 0]]])
assert.notEqual(displayGeometryKey(repeated, 'v1'), displayGeometryKey(repeated, 'v2'))
assert.notEqual(displayGeometryKey(repeated, 'v1'), displayGeometryKey({ ...repeated, endNode: 'A' }, 'v1'))
const savedRoute = { ...repeated, displayGeometry: repeatedFull, color: '#123456' }
assert.equal(savedRouteFeatures([savedRoute], true).features.length, 3)
assert.equal(savedRouteFeatures([savedRoute], true).features[0].properties.color, '#123456')
assert.equal(savedRouteFeatures([savedRoute], false).features.length, 0)
assert.equal(savedRouteFeatures([{ ...savedRoute, visible: false }], true).features.length, 0)
assert.equal(savedRouteFeatures([savedRoute], true, savedRoute.id).features.length, 0)
assert.equal(savedRouteFeatures([{ ...savedRoute, color: undefined }], true).features[0].properties.color, '#ff0000')
const big = Array.from({ length: 300 }, (_, i) => [i / 100, Math.sin(i / 5) / 10])
const indexed = prepareSegmentGeometry(big)
const exact = projectOntoSegment(indexed, [big[241][0], big[241][1]])
close(exact.coordinate[0], big[241][0]); close(exact.coordinate[1], big[241][1])

// Flags on the same segment establish direction from their positions.
const topology = indexPlannerGraph({ segments: [
  { id: 'a', start_node: 'A', end_node: 'B', length_m: 2000 },
  { id: 'head', start_node: 'Z', end_node: 'A', length_m: 1000 }
] })
topology.geometries = new Map([['a', a], ['head', prepareSegmentGeometry([[-1, 0], [0, 0]])]])
const empty = { id: 'r', name: 'Trip', segmentIds: [], startNode: null, endNode: null, waypoints: [] }
const append = (route, id, segmentId, coordinate, g = topology) => editRouteWaypoint(route, { type: 'append', waypointId: id, segmentId, coordinate }, g)
const oneFlag = append(empty, 'w1', 'a', [1.8, 0])
assert.equal(oneFlag.distance_m, 0)
const backwards = append(oneFlag, 'w2', 'a', [0.2, 0])
assert.deepEqual(backwards.segmentIds, ['a'])
assert.equal(backwards.startNode, 'B'); assert.equal(backwards.endNode, 'A')
close(backwards.distance_m, 1600)
const extended = append(backwards, 'w3', 'head', [-0.5, 0])
assert.deepEqual(extended.segmentIds, ['a', 'head'])
close(extended.distance_m, 2300)

// Once geometry arrives, endpoint direction uses the actual partial distance.
const choice = indexPlannerGraph({ segments: [
  { id: 'a', start_node: 'A', end_node: 'B', length_m: 2000 },
  { id: 'via-a', start_node: 'A', end_node: 'D', length_m: 100 },
  { id: 'via-b', start_node: 'B', end_node: 'D', length_m: 300 },
  { id: 'target', start_node: 'D', end_node: 'E', length_m: 1000 }
] })
const provisional = append(append(empty, 'p1', 'a', [1.9, 0], choice), 'p2', 'target', [3.5, 0], choice)
assert.deepEqual(provisional.segmentIds, ['a', 'via-a', 'target'])
choice.geometries = new Map([['a', a], ['target', prepareSegmentGeometry([[3, 0], [4, 0]])]])
const optimized = replanRouteEndpoints(provisional, choice, { avoidUnsafe: true, avoidRestricted: true })
assert.deepEqual(optimized.segmentIds, ['a', 'via-b', 'target'])
close(optimized.distance_m, 900)

;(async () => {
  const firstRecord = JSON.stringify({ id: 'a', legacy_id: 'old-a', coordinates: [[0, 0], [2, 0]] }) + '\n'
  const secondRecord = JSON.stringify({ id: 'b', legacy_id: null, coordinates: [[2, 0], [3, 0]] }) + '\n'
  const data = new TextEncoder().encode(firstRecord + secondRecord)
  let calls = 0
  global.fetch = async (url, options) => {
    calls++
    assert(url.includes('v=hash'))
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(options.headers.Range)
    const content = data.slice(Number(start), Number(end) + 1)
    return { ok: true, status: 206, headers: { get: () => `bytes ${start}-${end}/${data.length}` }, arrayBuffer: async () => content.buffer }
  }
  const store = new RouteGeometryStore('/routes.geometry', 'hash')
  const segment = { id: 'a', legacy_id: 'old-a', geometry_offset: 0, geometry_length: firstRecord.length }
  const loaded = await store.get(segment)
  assert.equal(store.peek('a'), loaded)
  await store.get(segment); assert.equal(calls, 1)
  await assert.rejects(store.get({ ...segment, id: 'wrong' }), /does not match/)
  global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => data.buffer })
  const whole = new RouteGeometryStore('/routes.geometry')
  const result = await whole.get({ id: 'b', geometry_offset: firstRecord.length, geometry_length: secondRecord.length })
  assert.deepEqual(result.coordinates, [[2, 0], [3, 0]], 'Fall back when the server ignores Range')
  console.log('Flag projections, partial routes, reverse and repeated segments, distance and indexed geometry loading checks passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
