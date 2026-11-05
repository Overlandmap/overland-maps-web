// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-route-layer-order.js
const assert = require('node:assert/strict')
const Module = require('node:module')
const originalLoad = Module._load
const slots = []
let cursor = 0
const hooks = {
  useRef(initial) { return slots[cursor++] ||= { current: initial } },
  useEffect(effect, deps) {
    const index = cursor++
    const old = slots[index]
    if (!old || deps.some((value, i) => value !== old.deps[i])) {
      old?.cleanup?.()
      slots[index] = { deps, cleanup: effect() }
    }
  }
}
Module._load = function(name, parent, main) {
  if (parent?.filename.endsWith('useSavedRouteOverlay.ts') && name === 'react') return hooks
  return originalLoad.call(this, name, parent, main)
}
const { useSavedRouteOverlay } = require('../src/hooks/useSavedRouteOverlay')
Module._load = originalLoad
const { addRouteLayers, orderRouteLayers, ROUTE_LAYER_IDS } = require('../src/lib/route-map')

const layers = []
const sources = {}
const listeners = new Set()
const map = {
  getLayer: id => layers.find(layer => layer.id === id),
  getSource: id => sources[id],
  addSource: (id, source) => { sources[id] = { ...source, setData(data) { this.data = data } } },
  addLayer: (layer, before) => {
    const index = before ? layers.findIndex(item => item.id === before) : layers.length
    assert(index >= 0)
    layers.splice(index, 0, layer)
  },
  moveLayer: (id, before) => {
    const index = layers.findIndex(layer => layer.id === id)
    assert(index >= 0)
    const [layer] = layers.splice(index, 1)
    map.addLayer(layer, before)
  },
  setLayoutProperty: (id, name, value) => { map.getLayer(id).layout[name] = value },
  on: (event, listener) => { assert.equal(event, 'style.load'); listeners.add(listener) },
  off: (event, listener) => { assert.equal(event, 'style.load'); listeners.delete(listener) }
}
const ref = { current: map }
const saved = ['saved-user-routes-line', 'saved-user-routes-point']
function render(planMode) {
  cursor = 0
  useSavedRouteOverlay(ref, true, [], true, null, planMode)
}
function assertBelowBorder(ids) {
  const border = layers.findIndex(layer => layer.id === 'border_post')
  assert(border >= 0)
  for (const id of ids) {
    const index = layers.findIndex(layer => layer.id === id)
    assert(index >= 0 && index < border, `${id} must be below border_post`)
  }
}

layers.push({ id: 'border_post' })
addRouteLayers(map, '/routes.pmtiles', true)
assertBelowBorder(ROUTE_LAYER_IDS)
render(false)
assertBelowBorder([...ROUTE_LAYER_IDS, ...saved])
orderRouteLayers(map)
assert(layers.findIndex(layer => layer.id === ROUTE_LAYER_IDS.at(-1)) < layers.findIndex(layer => layer.id === saved[0]))
render(true)
assert(layers.findIndex(layer => layer.id === saved[0]) > layers.findIndex(layer => layer.id === 'border_post'))
orderRouteLayers(map, true)
assert(layers.findIndex(layer => layer.id === saved[0]) > layers.findIndex(layer => layer.id === 'border_post'))
render(false)
assertBelowBorder([...ROUTE_LAYER_IDS, ...saved])

layers.splice(0)
for (const key of Object.keys(sources)) delete sources[key]
addRouteLayers(map, '/routes.pmtiles', true)
for (const listener of listeners) listener()
layers.push({ id: 'border_post' })
orderRouteLayers(map)
assertBelowBorder([...ROUTE_LAYER_IDS, ...saved])

layers.splice(0)
for (const key of Object.keys(sources)) delete sources[key]
layers.push({ id: 'border_post' })
addRouteLayers(map, '/routes.pmtiles', true)
for (const listener of listeners) listener()
orderRouteLayers(map)
assertBelowBorder([...ROUTE_LAYER_IDS, ...saved])
assert.deepEqual(saved.map(id => layers.findIndex(layer => layer.id === id)).sort((a, b) => a - b),
  saved.map(id => layers.findIndex(layer => layer.id === id)))
console.log('Route and border post layer ordering checks passed')
