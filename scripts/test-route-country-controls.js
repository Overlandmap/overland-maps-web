// node scripts/test-route-country-controls.js
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true, compilerOptions: { jsx: 'react-jsx' } })
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { PlanTools, CountryRoutingPrompt } = require('../src/components/PlanTools')
let changed, undone = 0
const props = { language: 'en', canUndo: true, onUndo: () => undone++,
  restrictions: { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true }, onChange: next => { changed = next } }
const markup = renderToStaticMarkup(React.createElement(PlanTools, props))
assert.equal((markup.match(/aria-checked="true"/g) || []).length, 3)
assert(markup.includes('Unsafe countries')); assert(markup.includes('Restricted access countries'))
assert(markup.includes('Exclude closed and bilateral'))
assert(!markup.includes('Exclude closed and bilateral borders'))
function elements(element) {
  if (!React.isValidElement(element)) return []
  return [element, ...React.Children.toArray(element.props.children).flatMap(elements)]
}
const buttons = elements(PlanTools(props)).filter(element => element.type === 'button')
buttons[0].props.onClick(); assert.equal(undone, 1)
buttons.find(button => button.props['aria-label'] === 'Unsafe countries').props.onClick()
assert.deepEqual(changed, { avoidUnsafe: false, avoidRestricted: true, excludeClosedBorders: true })
buttons.find(button => button.props['aria-label'] === 'Exclude closed and bilateral').props.onClick()
assert.deepEqual(changed, { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: false })
for (const reason of ['unsafe', 'forbidden', 'restricted']) {
  const dialog = renderToStaticMarkup(React.createElement(CountryRoutingPrompt, { reason, language: 'fr', onAllow() {}, onDismiss() {} }))
  assert(dialog.includes('Autoriser la traversée')); assert(dialog.includes('Garder exclus'))
  assert(dialog.includes('aria-describedby="country-routing-message"'))
}

// Run the planner hook with in-memory browser storage and asynchronous graph loading.
const Module = require('node:module'), originalLoad = Module._load
const slots = [], effects = []
let cursor = 0, dirty = false, result, enabled = true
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
const data = { archive_sha256: 'test', border_post_nodes: { P: 'post-bilateral' }, segments: [
  { id: 'start', start_node: 'A', end_node: 'B', length_m: 1, overlanding: 3 },
  { id: 'unsafe', start_node: 'B', end_node: 'C', length_m: 1, overlanding: 1 },
  { id: 'detour-one', start_node: 'B', end_node: 'F', length_m: 10, overlanding: 3 },
  { id: 'detour-two', start_node: 'F', end_node: 'C', length_m: 10, overlanding: 3 },
  { id: 'finish', start_node: 'C', end_node: 'D', length_m: 1, overlanding: 3 },
  { id: 'restricted', start_node: 'D', end_node: 'E', length_m: 1, overlanding: 2 },
  { id: 'forbidden', start_node: 'E', end_node: 'G', length_m: 1, overlanding: 0 },
  { id: 'border-a', start_node: 'A2', end_node: 'P', length_m: 1, overlanding: 3 },
  { id: 'border-b', start_node: 'P', end_node: 'B2', length_m: 1, overlanding: 3 },
  { id: 'border-d1', start_node: 'A2', end_node: 'Y2', length_m: 5, overlanding: 3 },
  { id: 'border-d2', start_node: 'Y2', end_node: 'B2', length_m: 5, overlanding: 3 },
  { id: 'border-end', start_node: 'B2', end_node: 'E2', length_m: 1, overlanding: 3 }
] }
const storage = new Map()
global.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
global.fetch = async url => ({ ok: true, json: async () => url.endsWith('.graph.json') ? data : { archive_sha256: 'test' } })
Module._load = function(name, parent, main) {
  if ((parent?.filename.endsWith('useRoutePlanner.ts') || parent?.filename.endsWith('usePlanRouteGeometry.ts')) && name === 'react') return hooks
  if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('data-loader')) return { loadCountryData: async () => ({ countries: [] }) }
  if (parent?.filename.endsWith('useRoutePlanner.ts') && name.includes('border-post-data')) return { loadBorderPosts: async () => ({ 'post-bilateral': { id: 'post-bilateral', is_open: 1 } }) }
  return originalLoad.call(this, name, parent, main)
}
const { useRoutePlanner } = require('../src/hooks/useRoutePlanner')
Module._load = originalLoad
function render() {
  for (let iterations = 0; iterations < 20; iterations++) {
    dirty = false; cursor = 0; result = useRoutePlanner(enabled, 'en')
    while (effects.length) effects.shift()()
    if (!dirty) return
  }
  throw new Error('Planner render did not settle')
}
const edit = (waypointId, segmentId) => ({ type: 'append', waypointId, segmentId, coordinate: [0, 0] })
;(async () => {
  render()
  for (let i = 0; i < 12 && !result.ready; i++) { await new Promise(resolve => setImmediate(resolve)); render() }
  assert(result.ready)
  assert.deepEqual(result.restrictions, { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true })
  assert.equal(result.editWaypoint(edit('w1', 'unsafe'), true), false)
  render(); assert.equal(result.blockedRequest, null, 'Hover previews must not open confirmation dialogs')
  result.editWaypoint(edit('w1', 'unsafe')); render()
  assert.equal(result.blockedRequest.reason, 'unsafe')
  assert.equal(result.routes.length, 0)
  result.dismissBlockedCountry(); render()
  assert.equal(result.routes.length, 0); assert.equal(result.restrictions.avoidUnsafe, true)
  result.editWaypoint(edit('w1', 'unsafe')); render(); result.confirmBlockedCountry(); render()
  assert.equal(result.restrictions.avoidUnsafe, false)
  assert.equal(result.restrictions.avoidRestricted, true)
  assert.deepEqual(result.activeRoute.segmentIds, ['unsafe'], 'Consent retries the original click')
  result.undo(); render(); assert.equal(result.routes.length, 0)
  result.changeRestrictions({ avoidUnsafe: true, avoidRestricted: true }); render()
  result.editWaypoint(edit('start', 'start')); render()
  result.editWaypoint(edit('finish', 'finish')); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'detour-one', 'detour-two', 'finish'])
  result.changeRestrictions({ avoidUnsafe: false, avoidRestricted: true }); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'unsafe', 'finish'])
  result.changeRestrictions({ avoidUnsafe: true, avoidRestricted: true }); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['start', 'detour-one', 'detour-two', 'finish'])
  result.editWaypoint(edit('restricted', 'restricted')); render()
  assert.equal(result.blockedRequest.reason, 'restricted')
  result.confirmBlockedCountry(); render()
  assert.equal(result.restrictions.avoidUnsafe, true)
  assert.equal(result.restrictions.avoidRestricted, false)
  assert.equal(result.activeRoute.segmentIds.at(-1), 'restricted')
  result.editWaypoint(edit('forbidden', 'forbidden')); render()
  assert.equal(result.blockedRequest.reason, 'forbidden')
  result.confirmBlockedCountry(); render()
  assert.equal(result.activeRoute.segmentIds.at(-1), 'forbidden')
  result.changeRestrictions({ avoidUnsafe: true, avoidRestricted: true }); render()
  assert.equal(result.policyConflict, true)
  assert.equal(result.activeRoute.segmentIds.at(-1), 'forbidden', 'An impossible replan must not delete a saved trip')
  result.changeRestrictions({ avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: false }); render()
  result.newRoute(); render()
  result.editWaypoint(edit('border-start', 'border-a')); render()
  result.editWaypoint(edit('border-finish', 'border-end')); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['border-a', 'border-b', 'border-end'])
  result.changeRestrictions({ ...result.restrictions, excludeClosedBorders: true }); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['border-a', 'border-d1', 'border-d2', 'border-end'])
  assert.equal(result.policyConflict, false)
  result.changeRestrictions({ ...result.restrictions, excludeClosedBorders: false }); render()
  assert.deepEqual(result.activeRoute.segmentIds, ['border-a', 'border-b', 'border-end'])
  enabled = false; render(); assert.equal(result.blockedRequest, null)
  console.log('Toolbar defaults, localized dialogs, consent/cancel replay, independent filters and active-route replanning checks passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
