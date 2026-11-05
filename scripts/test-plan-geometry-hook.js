// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-plan-geometry-hook.js
const assert = require('node:assert/strict')
const Module = require('node:module'), originalLoad = Module._load
const slots = [], effects = []
let cursor = 0, dirty = false, result
const equal = (a, b) => a && a.length === b.length && a.every((value, i) => value === b[i])
const hooks = {
  useState(initial) {
    const index = cursor++
    if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial }
    return [slots[index].value, next => {
      const value = typeof next === 'function' ? next(slots[index].value) : next
      if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true }
    }]
  },
  useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial } },
  useCallback(callback, deps) {
    const index = cursor++
    if (!equal(slots[index]?.deps, deps)) slots[index] = { callback, deps }
    return slots[index].callback
  },
  useEffect(effect, deps) {
    const index = cursor++, old = slots[index]
    if (!equal(old?.deps, deps)) effects.push(() => { old?.cleanup?.(); slots[index] = { deps, cleanup: effect() } })
  }
}
Module._load = function(name, parent, main) {
  if (parent?.filename.endsWith('usePlanRouteGeometry.ts') && name === 'react') return hooks
  return originalLoad.call(this, name, parent, main)
}
const { usePlanRouteGeometry } = require('../src/hooks/usePlanRouteGeometry')
Module._load = originalLoad
const { indexPlannerGraph } = require('../src/lib/route-planner')
const { RouteGeometryStore } = require('../src/lib/route-geometry')
const records = [
  JSON.stringify({ id: 'a', coordinates: [[0, 0], [2, 0]] }) + '\n',
  JSON.stringify({ id: 'b', coordinates: [[2, 0], [3, 0]] }) + '\n'
]
const bytes = new TextEncoder().encode(records.join(''))
let calls = 0
global.fetch = async (_url, options) => {
  calls++
  const [, start, end] = /bytes=(\d+)-(\d+)/.exec(options.headers.Range)
  const data = bytes.slice(+start, +end + 1)
  return { ok: true, status: 206, headers: { get: () => `bytes ${start}-${end}/${bytes.length}` }, arrayBuffer: async () => data.buffer }
}
const graph = indexPlannerGraph({ segments: [
  { id: 'a', start_node: 'A', end_node: 'B', length_m: 2000, geometry_offset: 0, geometry_length: records[0].length },
  { id: 'b', start_node: 'B', end_node: 'C', length_m: 1000, geometry_offset: records[0].length, geometry_length: records[1].length }
] })
const store = new RouteGeometryStore('/geometry', 'v')
let route = { id: 'r', name: 'Trip', segmentIds: ['a', 'b'], startNode: 'A', endNode: 'C', waypoints: [
  { id: 'w1', segmentId: 'a', segmentIndex: 0, coordinate: [0.5, 0], direction: 'forward' },
  { id: 'w2', segmentId: 'b', segmentIndex: 1, coordinate: [2.5, 0], direction: 'forward' }
] }
function render() {
  for (let iterations = 0; iterations < 20; iterations++) {
    dirty = false; cursor = 0; result = usePlanRouteGeometry(true, true, route, graph, store)
    while (effects.length) effects.shift()()
    if (!dirty) return
  }
  throw new Error('Geometry hook did not settle')
}
;(async () => {
  render(); assert.equal(result.loading, true); assert.equal(result.trimmed, null)
  for (let i = 0; i < 12 && !result.trimmed; i++) { await new Promise(resolve => setImmediate(resolve)); render() }
  assert(result.trimmed); assert.equal(calls, 2)
  assert(Math.abs(result.trimmed.distance_m - 2000) < 0.01)
  assert.equal(graph.geometries.size, 2)
  route = { ...route, waypoints: [{ ...route.waypoints[0], coordinate: [1, 0] }, route.waypoints[1]] }
  render()
  assert(Math.abs(result.trimmed.distance_m - 1500) < 0.01)
  assert.equal(calls, 2, 'Dragging within cached endpoint segments must not download them again')
  // Exercise the planner's storage and undo behavior with the same indexed geometry.
  slots.length = 0; effects.length = 0
  const storage = new Map()
  global.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
  const plannerGraph = { archive_sha256: 'archive', geometry_sha256: 'geometry', segments: Array.from(graph.segments.values()) }
  global.fetch = async (url, options) => {
    if (url.includes('.graph.json')) return { ok: true, json: async () => plannerGraph }
    if (url.includes('.tracks.json')) return { ok: true, json: async () => ({ archive_sha256: 'archive' }) }
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(options.headers.Range)
    const data = bytes.slice(+start, +end + 1)
    return { ok: true, status: 206, headers: { get: () => `bytes ${start}-${end}/${bytes.length}` }, arrayBuffer: async () => data.buffer }
  }
  Module._load = function(name, parent, main) {
    if (parent?.filename.endsWith('useRoutePlanner.ts') && name === 'react') return hooks
    if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('data-loader')) return { loadCountryData: async () => ({ countries: [] }) }
    if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('border-post-data')) return { loadBorderPosts: async () => ({ post: { id: 'post', is_open: 2 } }) }
    return originalLoad.call(this, name, parent, main)
  }
  const { useRoutePlanner } = require('../src/hooks/useRoutePlanner')
  Module._load = originalLoad
  let planner
  function renderPlanner() {
    for (let iterations = 0; iterations < 20; iterations++) {
      dirty = false; cursor = 0; planner = useRoutePlanner(true, 'en')
      while (effects.length) effects.shift()()
      if (!dirty) return
    }
    throw new Error('Planner hook did not settle')
  }
  async function settle() { for (let i = 0; i < 5; i++) { await new Promise(resolve => setImmediate(resolve)); renderPlanner() } }
  const saved = () => JSON.parse(storage.get('overland-planned-routes-v1'))[0]
  renderPlanner(); await settle(); assert(planner.ready)
  planner.editWaypoint({ type: 'append', waypointId: 'w1', segmentId: 'a', coordinate: [0.5, 0] }); renderPlanner(); await settle()
  assert.equal(planner.distanceMetres, 0); assert.equal(saved().distance_m, 0)
  planner.editWaypoint({ type: 'append', waypointId: 'w2', segmentId: 'b', coordinate: [2.5, 0] }); renderPlanner(); await settle()
  assert(Math.abs(planner.distanceMetres - 2000) < 0.01)
  assert(Math.abs(saved().distance_m - 2000) < 0.01)
  assert.deepEqual(saved().displayGeometry.features.map(f => f.geometry.coordinates), [[[0.5, 0], [2, 0]], [[2, 0], [2.5, 0]]])
  planner.setRouteColor(planner.activeRoute.id, '#00aa44'); renderPlanner(); await settle()
  planner.setRouteVisibility(planner.activeRoute.id, false); renderPlanner(); await settle()
  assert.equal(saved().color, '#00aa44'); assert.equal(saved().visible, false)
  const originalGeometry = JSON.stringify(saved().displayGeometry)
  planner.editWaypoint({ type: 'move', waypointId: 'w1', segmentId: 'a', coordinate: [1, 0] }, true); renderPlanner()
  assert(Math.abs(planner.distanceMetres - 1500) < 0.01)
  assert(Math.abs(saved().distance_m - 2000) < 0.01, 'A drag preview must not overwrite saved distance')
  assert.equal(JSON.stringify(saved().displayGeometry), originalGeometry, 'A preview must not overwrite persisted geometry')
  planner.editWaypoint({ type: 'move', waypointId: 'w1', segmentId: 'a', coordinate: [1, 0] }); renderPlanner(); await settle()
  assert(Math.abs(saved().distance_m - 1500) < 0.01)
  assert.notEqual(JSON.stringify(saved().displayGeometry), originalGeometry)
  planner.undo(); renderPlanner(); await settle()
  assert(Math.abs(saved().distance_m - 2000) < 0.01)
  assert.equal(JSON.stringify(saved().displayGeometry), originalGeometry)
  console.log('Asynchronous endpoint loading, route trimming and cached drag previews checks passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
