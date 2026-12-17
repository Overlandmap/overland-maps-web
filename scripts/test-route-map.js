// Run with: TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-route-map.js
const assert = require('node:assert/strict')
const { SUPPORTED_LANGUAGES, getRoutePopupLabels, getTranslatedOverlandingStatus } = require('../src/lib/i18n')
const { validateStyleMin, expression } = require('@maplibre/maplibre-gl-style-spec')
const { addRouteLayers, orderRouteLayers, ROUTE_LAYER_IDS, setHighlightedSegment, setRouteAwareStyle, segmentLengthKm } = require('../src/lib/route-map')

const layers = []
const sources = {}
const moves = []
const map = {
  getSource: id => sources[id],
  addSource: (id, source) => { sources[id] = source },
  getLayer: id => layers.find(layer => layer.id === id),
  addLayer: layer => layers.push(layer),
  setLayoutProperty: (id, name, value) => { map.getLayer(id).layout[name] = value },
  setPaintProperty: (id, name, value) => { map.getLayer(id).paint[name] = value },
  moveLayer: (id, before) => moves.push([id, before]),
  setFilter: (id, filter) => { map.getLayer(id).filter = filter }
}
addRouteLayers(map, '/routes.pmtiles', true)
assert.deepEqual(validateStyleMin({ version: 8, sources, layers }), [])
assert.deepEqual(layers.map(layer => layer.id), [...ROUTE_LAYER_IDS])
assert(layers.every(layer => layer['source-layer'] === 'segments'))
assert.equal(map.getLayer('route-land-outline').paint['line-color'], '#000000')
// Showing a whole track was removed together with the popup button: no track highlight layers remain.
for (const id of ['route-highlight', 'route-highlight-ferry', 'route-highlight-shipping', 'route-highlight-points']) assert.equal(map.getLayer(id), undefined, id)
const colorOf = (id, property, properties, zoom = 5) => expression.createExpression(map.getLayer(id).paint[property]).value
  .evaluate({ zoom }, { type: 'LineString', properties }).toString()
for (const id of ['route-ferry', 'route-shipping']) {
  assert.equal(colorOf(id, 'line-color', { mode: 'ferry' }), '#2563eb')
  assert.equal(colorOf(id, 'line-color', { mode: 'ferry', is_open: 2 }), '#2563eb')
}
assert(layers.indexOf(map.getLayer('route-land-outline')) < layers.indexOf(map.getLayer('route-land')))
assert(layers.indexOf(map.getLayer('route-land-escort-outline')) < layers.indexOf(map.getLayer('route-land')))
const matchesFilter = (id, properties) => {
  const compiled = expression.createExpression(map.getLayer(id).filter)
  assert.equal(compiled.result, 'success')
  return compiled.value.evaluate({ zoom: 5 }, { type: 'LineString', properties })
}
for (const escort of [undefined, false, true]) {
  const properties = { mode: 'land', escort }
  assert.equal(matchesFilter('route-land-outline', properties), escort !== true)
  assert.equal(matchesFilter('route-land-escort-outline', properties), escort === true)
}
assert.equal(matchesFilter('route-land-escort-outline', { mode: 'ferry', escort: true }), false)
assert.deepEqual(map.getLayer('route-land-escort-outline').paint['line-dasharray'], [1, 1])
const colorBefore = expression.createExpression(map.getLayer('route-land').paint['line-color']).value
assert.equal(colorBefore.evaluate({ zoom: 5 }, { type: 'LineString', properties: { id: 'a' } }).toString(), '#ffffff')
for (const [id, open, closed] of [['route-land', '#ffffff', '#000000'], ['route-ferry', '#2563eb', '#ff0000'], ['route-shipping', '#2563eb', '#ff0000']]) {
  assert.equal(colorOf(id, 'line-color', { id: 'a', is_open: 0 }), closed, `${id} closed`)
  assert.equal(colorOf(id, 'line-color', { id: 'a', is_open: 1 }), open, `${id} bilateral keeps its colour`)
  assert.equal(colorOf(id, 'line-color', { id: 'a', is_open: 2 }), open, `${id} open keeps its colour`)
  assert.equal(colorOf(id, 'line-color', { id: 'a' }), open, `${id} without is_open keeps its colour`)
}
assert.equal(colorOf('route-segment-points', 'circle-color', { mode: 'ferry', is_open: 0 }), '#ff0000')
assert.equal(colorOf('route-segment-points', 'circle-color', { mode: 'shipping', is_open: 0 }), '#ff0000')
assert.equal(colorOf('route-segment-points', 'circle-color', { mode: 'ferry' }), '#2563eb')
assert.equal(colorOf('route-segment-points', 'circle-color', { mode: 'land', is_open: 0 }), '#000000')
assert.equal(colorOf('route-segment-points', 'circle-color', { mode: 'land' }), '#ffffff')
assert.deepEqual(layers.find(layer => layer.id === 'route-ferry').paint['line-dasharray'], [3, 2])
assert.deepEqual(layers.find(layer => layer.id === 'route-shipping').paint['line-dasharray'], [0.2, 2])
for (const id of ['route-land', 'route-ferry', 'route-shipping']) {
  const compiled = expression.createExpression(map.getLayer(id).paint['line-width'])
  assert.equal(compiled.result, 'success')
  for (const [zoom, width] of [[1, 1], [4, 1.5], [5, 3], [6, 3], [8, 4.5], [10, 6]]) {
    assert.equal(compiled.value.evaluate({ zoom }), width)
  }
}
const outline = expression.createExpression(map.getLayer('route-land-outline').paint['line-width'])
assert.equal(outline.value.evaluate({ zoom: 5 }), 7)
assert.equal(outline.value.evaluate({ zoom: 10 }), 14)
assert.equal(segmentLengthKm({ segment_length_km: 0, length_m: 2200 }), 0)
assert.equal(segmentLengthKm({ length_m: 1499 }), 1)
assert.equal(segmentLengthKm({ length_m: 1500 }), 2)
assert.equal(segmentLengthKm({}), null)
for (const removed of ['showRoute', 'routeLength', 'findingRoute', 'boundsUnavailable']) assert.equal(getRoutePopupLabels('en')[removed], undefined, removed)
assert.equal(getTranslatedOverlandingStatus(3, 'en'), 'Open')
assert.equal(getTranslatedOverlandingStatus(0, 'en'), 'Forbidden')
assert.equal(getTranslatedOverlandingStatus(NaN, 'en'), 'Unknown')
for (const { code } of SUPPORTED_LANGUAGES) {
  const labels = getRoutePopupLabels(code)
  for (const [key, value] of Object.entries(labels)) {
    assert.equal(typeof value, 'string', `${code}.${key}`)
    assert(value.length > 0, `${code}.${key}`)
  }
  for (const value of [0, 1, 2, 3, NaN]) assert(getTranslatedOverlandingStatus(value, code).length > 0)
}
addRouteLayers(map, '/routes.pmtiles', false)
assert.equal(layers.length, ROUTE_LAYER_IDS.length)
assert(layers.every(layer => layer.layout.visibility === 'none'))
setHighlightedSegment(map, 'segment-selected')
assert.equal(map.getLayer('route-segment-selected').paint['line-color'], '#000000')
assert.equal(map.getLayer('route-segment-selected-point').paint['circle-color'], '#000000')
assert.deepEqual(map.getLayer('route-segment-selected').filter, ['==', ['get', 'id'], 'segment-selected'])
assert.deepEqual(map.getLayer('route-segment-selected-point').filter, ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'id'], 'segment-selected']])
setHighlightedSegment(map, null)
assert.deepEqual(map.getLayer('route-segment-selected').filter, ['==', ['get', 'id'], ''])
assert.deepEqual(validateStyleMin({ version: 8, sources, layers }), [])
layers.push({ id: 'border_post' })
orderRouteLayers(map)
assert(moves.every(([, before]) => before === 'border_post'))
// MapLibre's diff update can remove custom layers without style.load. The
// style switch must request a full reload, after which our listener restores
// route layers with the current visibility and selected segment.
let styleLoadCount = 0
const transitionMap = {
  ...map,
  setStyle: (_url, options) => {
    assert.equal(options.diff, false)
    layers.splice(0)
    delete sources['route-segments']
    styleLoadCount++
    addRouteLayers(transitionMap, '/routes.pmtiles', styleLoadCount === 2, 'segment-selected')
  }
}
setRouteAwareStyle(transitionMap, '/styles/climate.json')
assert(ROUTE_LAYER_IDS.every(id => transitionMap.getLayer(id).layout.visibility === 'none'))
setRouteAwareStyle(transitionMap, '/styles/basemap.json')
assert(ROUTE_LAYER_IDS.every(id => transitionMap.getLayer(id).layout.visibility === 'visible'))
assert.deepEqual(transitionMap.getLayer('route-segment-selected').filter, ['==', ['get', 'id'], 'segment-selected'])

console.log('Route style, status, visibility and layer ordering checks passed')
