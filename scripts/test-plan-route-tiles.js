// node scripts/test-plan-route-tiles.js
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true, compilerOptions: { jsx: 'react-jsx' } })
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { groupRouteTiles, planRouteNodes, needsCarnetIcon, overlandingBadgeClass } = require('../src/lib/plan-route-tiles')
const { getBorderPostStatus } = require('../src/lib/border-post-status')
const { SUPPORTED_LANGUAGES } = require('../src/lib/i18n')
const { PlanRouteTileList } = require('../src/components/PlanRouteContents')

const segments = new Map([
  ['a', { id: 'a', name: 'Do not show this track name', mode: 'land', countries: ['AAA'], length_m: 1000 }],
  ['b', { id: 'b', mode: 'land', countries: ['AAA'], length_m: 2500 }],
  ['c', { id: 'c', mode: 'land', countries: ['BBB'], length_m: 3000 }],
  ['f', { id: 'f', name: 'ferry Strait crossing', mode: 'ferry', countries: ['BBB', 'AAA'], length_m: 4000 }],
  ['fd', { id: 'fd', name: 'ferry Same-country crossing', mode: 'ferry', countries: ['AAA', 'AAA'], length_m: 4000 }],
  ['s', { id: 's', name: 'Shipping Overseas freight', mode: 'shipping', countries: ['AAA', 'BBB'], length_m: 12345000 }],
  ['multi', { id: 'multi', mode: 'land', countries: ['AAA', 'BBB'], length_m: 9000 }],
  ['unknown', { id: 'unknown', mode: 'land', countries: [], length_m: 100 }]
])
const info = id => segments.get(id)
const route = { id: 'r', name: 'Route', segmentIds: ['a', 'b', 'a', 'c', 'f', 'a', 's'],
  startNode: 'A', endNode: 'Z', waypoints: [
    { id: 'w1', segmentId: 'a', segmentIndex: 0, coordinate: [0, 0] },
    { id: 'w2', segmentId: 'b', segmentIndex: 1, coordinate: [1, 0] },
    { id: 'w3', segmentId: 's', segmentIndex: 6, coordinate: [6, 0] }
  ] }
const tiles = groupRouteTiles(route, info)
assert.deepEqual(tiles.map(tile => tile.segmentIds), [['a', 'b', 'a'], ['c'], ['f'], ['a'], ['s']])
assert.equal(tiles[0].length_m, 4500, 'Count every traversal before summing the country distance')
assert.equal(tiles[0].startIndex, 0)
assert.equal(tiles[0].endIndex, 2)
assert.equal(groupRouteTiles(route, info, [100, 2500, 1000, 3000, 4000, 1000, 123])[0].length_m, 3600)
assert.equal(groupRouteTiles(route, info, null)[0].length_m, null, 'Do not show a full segment length while its trimmed length is loading')
assert.equal(groupRouteTiles({ ...route, segmentIds: ['multi', 'multi', 'unknown', 'unknown'] }, info).length, 4)
assert.equal(groupRouteTiles({ ...route, segmentIds: [] }, info).length, 0)
assert(needsCarnetIcon(2)); assert(needsCarnetIcon('2')); assert(needsCarnetIcon(2, true))
assert(!needsCarnetIcon(1)); assert(needsCarnetIcon(1, true)); assert(!needsCarnetIcon(1, false))
assert(!needsCarnetIcon(0)); assert(!needsCarnetIcon(-1)); assert(!needsCarnetIcon(undefined))
assert.equal(overlandingBadgeClass(0), 'bg-black text-white')
assert.equal(overlandingBadgeClass(3), 'bg-green-500 text-white')

const countries = new Map([
  ['AAA', { id: 'AAA', name: 'Country A', translations: { fr: 'Pays A' }, parameters: { overlanding: 3, carnet: 2 } }],
  ['BBB', { id: 'BBB', name: 'Country B', translations: { fr: 'Pays B' }, parameters: { overlanding: 0, carnet: 1 } }]
])
let selected = null, removed = null
const props = { route, language: 'fr', segmentInfo: info, countries, selectedSegments: ['a', 'b'],
  onSelect: ids => { selected = ids }, onRemoveWaypoint: id => { removed = id } }
const markup = renderToStaticMarkup(React.createElement(PlanRouteTileList, props))
assert(markup.includes('Pays A')); assert(markup.includes('Pays B'))
assert(!markup.includes('Do not show this track name'))
assert(markup.includes('compass-name-red'))
assert(markup.includes('title="Ouvert"'))
assert(markup.includes('5 km'), 'Display cumulative country distance rounded to an integer')
assert(!markup.includes('12\u202f345'), 'Hide shipping distance')
assert(markup.includes('Transport maritime')); assert(markup.includes('Ferry'))
assert(markup.includes('Étape 2'), 'Keep waypoints inside a collapsed country group')
assert(markup.includes('aria-pressed="true"'))
assert(markup.includes('Carnet'))
const transportMarkup = renderToStaticMarkup(React.createElement(PlanRouteTileList, {
  ...props, route: { ...route, segmentIds: ['f', 's'], waypoints: [] }
}))
assert(transportMarkup.includes('Strait crossing'))
assert(transportMarkup.includes('Overseas freight'))
assert(!transportMarkup.includes('ferry Strait crossing'))
assert(!transportMarkup.includes('Shipping Overseas freight'))
assert(!transportMarkup.includes('AAA')); assert(!transportMarkup.includes('BBB'))
assert(transportMarkup.includes('4 km'))
assert(!transportMarkup.includes('12\u202f345'))
const domesticFerryRoute = { ...route, segmentIds: ['a', 'fd', 'b'], waypoints: [] }
let selectedFerry = null
const domesticFerryMarkup = renderToStaticMarkup(React.createElement(PlanRouteTileList, {
  ...props, route: domesticFerryRoute, onSelectFerry: id => { selectedFerry = id }
}))
assert.equal(groupRouteTiles(domesticFerryRoute, info).length, 1, 'Merge land and ferry segments from one country')
assert.equal(groupRouteTiles(domesticFerryRoute, info)[0].mode, 'land')
assert(domesticFerryMarkup.includes('Same-country crossing'))
assert(domesticFerryMarkup.includes('8 km'), 'Include the ferry in the rounded country total')
assert(domesticFerryMarkup.includes('4 km'), 'Show the ferry distance')
const ferryButtons = elements(PlanRouteTileList({
  ...props, route: domesticFerryRoute, onSelectFerry: id => { selectedFerry = id }
})).filter(element => element.type === 'button')
ferryButtons.find(button => button.props.className?.includes('compass-ferry-row')).props.onClick({ stopPropagation() {} })
assert.equal(selectedFerry, 'fd')
function elements(element) {
  if (!React.isValidElement(element)) return []
  return [element, ...React.Children.toArray(element.props.children).flatMap(elements)]
}
const renderedElements = elements(PlanRouteTileList(props))
const buttons = renderedElements.filter(element => element.type === 'button')
renderedElements.find(element => element.props.role === 'button' && element.props['aria-pressed'] === true).props.onClick()
assert.deepEqual(selected, ['a', 'b', 'a'], 'A grouped tile selects every segment')
buttons.find(button => button.props['aria-label'] === 'Supprimer l’étape Étape 2').props.onClick()
assert.equal(removed, 'w2')

const boundarySegments = new Map([
  ['one', { id: 'one', start_node: 'A', end_node: 'post-1', mode: 'land', countries: ['AAA'], length_m: 1000 }],
  ['two', { id: 'two', start_node: 'post-1', end_node: 'C', mode: 'land', countries: ['AAA'], length_m: 2000 }],
  ['three', { id: 'three', start_node: 'C', end_node: 'post-2', mode: 'land', countries: ['BBB'], length_m: 3000 }],
  ['four', { id: 'four', start_node: 'post-2', end_node: 'D', mode: 'land', countries: ['BBB'], length_m: 4000 }]
])
const boundaryInfo = id => boundarySegments.get(id)
const boundaryRoute = { id: 'boundary', name: 'Crossings', segmentIds: ['one', 'two', 'three', 'four'], startNode: 'A', endNode: 'D', waypoints: [] }
const borderPosts = new Map([
  ['post-1', { id: 'post-1', name: 'Alpha crossing', is_open: 1 }],
  ['post-2', { id: 'post-2', name: 'Beta crossing', is_open: 3 }],
  ['unrelated', { id: 'unrelated', name: 'Not visited', is_open: 2 }]
])
assert.deepEqual(planRouteNodes(boundaryRoute, boundaryInfo), ['A', 'post-1', 'C', 'post-2', 'D'])
assert.equal(groupRouteTiles(boundaryRoute, boundaryInfo).length, 2)
assert.equal(groupRouteTiles(boundaryRoute, boundaryInfo, undefined, new Set(borderPosts.keys())).length, 4,
  'A border post stays visible even when both neighboring segments share a country')
const backwards = { ...boundaryRoute, segmentIds: [...boundaryRoute.segmentIds].reverse(), startNode: 'D', endNode: 'A' }
assert.deepEqual(planRouteNodes(backwards, boundaryInfo), ['D', 'post-2', 'C', 'post-1', 'A'])
const retraced = { ...boundaryRoute, segmentIds: ['one', 'one'], startNode: 'A', endNode: 'A' }
assert.deepEqual(planRouteNodes(retraced, boundaryInfo), ['A', 'post-1', 'A'])
assert.equal(planRouteNodes({ ...boundaryRoute, endNode: 'wrong' }, boundaryInfo), null)
let openedCountry = null, openedPost = null, stopped = 0
const boundaryProps = { ...props, route: boundaryRoute, segmentInfo: boundaryInfo, borderPosts,
  onOpenCountry: (code, data) => { openedCountry = { code, data } }, onOpenBorderPost: post => { openedPost = post } }
const crossingMarkup = renderToStaticMarkup(React.createElement(PlanRouteTileList, boundaryProps))
assert(crossingMarkup.indexOf('Alpha crossing') > crossingMarkup.indexOf('Pays A'))
assert(crossingMarkup.indexOf('Beta crossing') > crossingMarkup.indexOf('Pays B'))
assert(!crossingMarkup.includes('Not visited'))
assert(crossingMarkup.includes(getBorderPostStatus(1, 'fr').label))
assert(crossingMarkup.includes(getBorderPostStatus(3, 'fr').label))
const crossingButtons = elements(PlanRouteTileList(boundaryProps)).filter(element => element.type === 'button')
crossingButtons.find(button => button.props['aria-label'] === 'Pays A: Ouvert').props.onClick({ stopPropagation() { stopped++ } })
assert.equal(openedCountry.code, 'AAA'); assert.equal(openedCountry.data.name, 'Country A'); assert.equal(stopped, 1)
crossingButtons.find(button => button.props.title === 'Alpha crossing').props.onClick()
assert.equal(openedPost.id, 'post-1')
const extendedSegments = new Map([
  ['one', { ...boundarySegments.get('one'), end_node: 'node-extended-1' }],
  ['two', { ...boundarySegments.get('two'), start_node: 'node-extended-1' }],
  ['three', { ...boundarySegments.get('three'), end_node: 'node-extended-2' }],
  ['four', { ...boundarySegments.get('four'), start_node: 'node-extended-2' }]
])
const extendedProps = { ...boundaryProps, segmentInfo: id => extendedSegments.get(id),
  borderPostForNode: node => node.startsWith('node-extended-') ? 'post-1' : node }
const extendedMarkup = renderToStaticMarkup(React.createElement(PlanRouteTileList, extendedProps))
assert.equal((extendedMarkup.match(/Alpha crossing/g) || []).length, 4,
  'Distinct graph nodes can refer to the same border post without merging the route')
assert(!extendedMarkup.includes('Beta crossing'))
assert.equal(getBorderPostStatus(0, 'en').label, 'Closed')
assert.equal(getBorderPostStatus(1, 'en').label, 'Bilateral')
assert.equal(getBorderPostStatus(2, 'en').label, 'Open')
assert.equal(getBorderPostStatus(3, 'en').label, 'Restricted')
assert.equal(getBorderPostStatus(undefined, 'en').label, 'Unknown')
for (const { code } of SUPPORTED_LANGUAGES) {
  for (const value of [0, 1, 2, 3, -1]) assert(getBorderPostStatus(value, code).label.length > 0)
}
console.log('Country grouping, cumulative distances, localized badges, carnet/transport icons, shipping distances and tile selection checks passed')
