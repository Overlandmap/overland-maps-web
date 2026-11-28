// node scripts/test-trip-import-hook.js
// Opening a shared link: the planner hook creates the trip once the graph is loaded, with the shared restrictions.
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true, compilerOptions: { jsx: 'react-jsx' } })
const assert = require('node:assert/strict')
const Module = require('node:module'), originalLoad = Module._load
const { prepareSegmentGeometry } = require('../src/lib/route-geometry')

const coordinates = {
  start: [[0, 0], [0, 1]], unsafe: [[0, 1], [0, 2]], 'detour-one': [[0, 1], [1, 1]], 'detour-two': [[1, 1], [1, 2]], finish: [[0, 2], [0, 3]]
}
const geometries = new Map(Object.entries(coordinates).map(([id, line]) => [id, prepareSegmentGeometry(line)]))
const realGeometry = require('../src/lib/route-geometry')
class FakeGeometryStore {
  async get(segment) { return geometries.get(segment.id) }
  peek(id) { return geometries.get(id) }
}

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
const data = { archive_sha256: 'test', geometry_sha256: 'geo', border_post_nodes: {}, segments: [
  { id: 'start', start_node: 'A', end_node: 'B', length_m: 1, overlanding: 3 },
  { id: 'unsafe', start_node: 'B', end_node: 'C', length_m: 1, overlanding: 1 },
  { id: 'detour-one', start_node: 'B', end_node: 'F', length_m: 10, overlanding: 3 },
  { id: 'detour-two', start_node: 'F', end_node: 'C', length_m: 10, overlanding: 3 },
  { id: 'finish', start_node: 'C', end_node: 'D', length_m: 1, overlanding: 3 }
] }
const storage = new Map([['overland-planned-routes-v1', '[]']])
global.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
global.fetch = async url => ({ ok: true, json: async () => url.endsWith('.graph.json') ? data : { archive_sha256: 'test' } })
Module._load = function(name, parent, main) {
  if ((parent?.filename.endsWith('useRoutePlanner.ts') || parent?.filename.endsWith('usePlanRouteGeometry.ts')) && name === 'react') return hooks
  if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('data-loader')) return { loadCountryData: async () => ({ countries: [] }) }
  if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('border-post-data')) return { loadBorderPosts: async () => ({ unused: { id: 'unused', is_open: 2 } }) }
  if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('route-geometry')) return { ...realGeometry, RouteGeometryStore: FakeGeometryStore }
  return originalLoad.call(this, name, parent, main)
}
const { useRoutePlanner } = require('../src/hooks/useRoutePlanner')
Module._load = originalLoad
function render() {
  for (let iterations = 0; iterations < 30; iterations++) {
    dirty = false; cursor = 0; result = useRoutePlanner(true, 'en')
    while (effects.length) effects.shift()()
    if (!dirty) return
  }
  throw new Error('Planner render did not settle')
}
const settle = async () => {
  for (let i = 0; i < 30; i++) { await new Promise(resolve => setImmediate(resolve)); render() }
}

;(async () => {
  render()
  await settle()
  assert(result.ready)
  assert.equal(result.routes.length, 0)

  result.importTrip({ name: 'Shared trip', waypoints: [[0, 0.5], [0, 2.5]], restrictions: { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true } })
  await settle()
  assert.equal(result.routes.length, 1, 'The shared trip is created')
  assert.equal(result.routes[0].name, 'Shared trip')
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'detour-one', 'detour-two', 'finish'], 'Recalculated with the shared flags')
  assert.deepEqual(result.restrictions, { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true }, 'Switches show the shared flags')
  assert.deepEqual(JSON.parse(storage.get('overland-planned-routes-v1'))[0].restrictions, { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true })

  // A link whose waypoint cannot be used under its flags creates nothing and reports an error.
  result.importTrip({ name: 'Blocked', waypoints: [[0, 0.5], [0, 1.5]], restrictions: { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true } })
  await settle()
  assert.equal(result.routes.length, 1)
  assert(result.error, 'An error is shown for a link that cannot be calculated')

  console.log('Shared trip import checks passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
