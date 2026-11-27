// node scripts/test-trip-restrictions.js
// Each trip keeps its own routing restriction flags: they are copied into new trips, restored when a trip is selected, and used when the trip is re-routed.
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true, compilerOptions: { jsx: 'react-jsx' } })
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
// Same network shape as test-route-country-controls.js: "unsafe" is the short path, "detour-*" avoids it.
const data = { archive_sha256: 'test', border_post_nodes: {}, segments: [
  { id: 'start', start_node: 'A', end_node: 'B', length_m: 1, overlanding: 3 },
  { id: 'unsafe', start_node: 'B', end_node: 'C', length_m: 1, overlanding: 1 },
  { id: 'detour-one', start_node: 'B', end_node: 'F', length_m: 10, overlanding: 3 },
  { id: 'detour-two', start_node: 'F', end_node: 'C', length_m: 10, overlanding: 3 },
  { id: 'finish', start_node: 'C', end_node: 'D', length_m: 1, overlanding: 3 }
] }
const storage = new Map()
global.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
global.fetch = async url => ({ ok: true, json: async () => url.endsWith('.graph.json') ? data : { archive_sha256: 'test' } })
Module._load = function(name, parent, main) {
  if ((parent?.filename.endsWith('useRoutePlanner.ts') || parent?.filename.endsWith('usePlanRouteGeometry.ts')) && name === 'react') return hooks
  if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('data-loader')) return { loadCountryData: async () => ({ countries: [] }) }
  if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('border-post-data')) return { loadBorderPosts: async () => ({ unused: { id: 'unused', is_open: 2 } }) }
  return originalLoad.call(this, name, parent, main)
}
const { useRoutePlanner } = require('../src/hooks/useRoutePlanner')
Module._load = originalLoad
let enabled = true
function render() {
  for (let iterations = 0; iterations < 20; iterations++) {
    dirty = false; cursor = 0; result = useRoutePlanner(enabled, 'en')
    while (effects.length) effects.shift()()
    if (!dirty) return
  }
  throw new Error('Planner render did not settle')
}
const edit = (waypointId, segmentId) => ({ type: 'append', waypointId, segmentId, coordinate: [0, 0] })
const flags = (avoidUnsafe, avoidRestricted = true, excludeClosedBorders = true) => ({ avoidUnsafe, avoidRestricted, excludeClosedBorders })
const stored = () => JSON.parse(storage.get('overland-planned-routes-v1'))

;(async () => {
  render()
  for (let i = 0; i < 12 && !result.ready; i++) { await new Promise(resolve => setImmediate(resolve)); render() }
  assert(result.ready)

  // Trip A: unsafe countries allowed, so the route may use the short "unsafe" segment.
  result.newRoute(); render()
  const tripA = result.activeId
  result.changeRestrictions(flags(false)); render()
  result.editWaypoint(edit('a1', 'start')); render()
  result.editWaypoint(edit('a2', 'finish')); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'unsafe', 'finish'])
  assert.deepEqual(stored().find(route => route.id === tripA).restrictions, flags(false), 'Flags are stored in the trip')

  // A new trip copies the current switches (unsafe allowed).
  result.newRoute(); render()
  const tripB = result.activeId
  assert.deepEqual(result.restrictions, flags(false), 'New trip copies the current switches')
  assert.deepEqual(stored().find(route => route.id === tripB).restrictions, flags(false))

  // Trip B: switch unsafe countries back on, so its route must detour.
  result.changeRestrictions(flags(true)); render()
  result.editWaypoint(edit('b1', 'start')); render()
  result.editWaypoint(edit('b2', 'finish')); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'detour-one', 'detour-two', 'finish'])

  // Selecting trip A restores its switches; selecting B restores B's.
  result.selectRoute(tripA); render()
  assert.deepEqual(result.restrictions, flags(false), 'Selecting trip A shows its own switches')
  assert.equal(result.policyConflict, false)
  result.selectRoute(tripB); render()
  assert.deepEqual(result.restrictions, flags(true), 'Selecting trip B shows its own switches')

  // Re-routing uses the trip's stored flags: switching trip A's flags to unsafe-blocked re-routes A around "unsafe".
  result.selectRoute(tripA); render()
  result.changeRestrictions(flags(true)); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'detour-one', 'detour-two', 'finish'])
  assert.deepEqual(stored().find(route => route.id === tripA).restrictions, flags(true))
  result.changeRestrictions(flags(false)); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'unsafe', 'finish'])

  // Undo restores the flags stored in the previous state of the trip.
  result.undo(); render()
  assert.deepEqual(result.restrictions, flags(true), 'Undo restores the switches of the undone state')

  console.log('Per-trip restriction storage, copying, switching, re-routing and undo checks passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
