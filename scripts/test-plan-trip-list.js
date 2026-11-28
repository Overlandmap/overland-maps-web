// node scripts/test-plan-trip-list.js
// Trip list: start and end waypoint rows, no segment-end buttons, and the distance / country / visa summary.
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true, compilerOptions: { jsx: 'react-jsx' } })
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { PlanRouteTileList } = require('../src/components/PlanRouteContents')
const { routeCountrySummary } = require('../src/lib/plan-route-tiles')
const { planLabels } = require('../src/lib/plan-i18n')

const segments = new Map([
  ['s1', { id: 's1', start_node: 'A', end_node: 'B', length_m: 1000, mode: 'land', countries: ['FRA'] }],
  ['s2', { id: 's2', start_node: 'B', end_node: 'C', length_m: 2000, mode: 'land', countries: ['FRA', 'ESP'] }],
  ['s3', { id: 's3', start_node: 'C', end_node: 'D', length_m: 500, mode: 'land', countries: ['MAR'] }]
])
const info = id => segments.get(id)
const route = { id: 'r', name: 'R', segmentIds: ['s1', 's2', 's3'], startNode: 'A', endNode: 'D', distance_m: 3500, waypoints: [
  { id: 'w0', coordinate: [0, 0], segmentId: 's1', segmentIndex: 0 },
  { id: 'w1', coordinate: [1, 1], segmentId: 's2', segmentIndex: 1 },
  { id: 'w2', coordinate: [2, 2], segmentId: 's3', segmentIndex: 2 }
] }
const countries = new Map([['FRA', { parameters: { visa: 2 } }], ['ESP', { parameters: { visa: 0 } }], ['MAR', { parameters: { visa: 3 } }]])

// Visa on arrival (1) and ETA do not count; e-visa (2) and visa (3, 4) do.
assert.deepEqual(routeCountrySummary(route, info, countries), { countryCount: 3, visaCount: 2 })
assert.deepEqual(routeCountrySummary(route, info, new Map([['FRA', { parameters: { visa: 1 } }]])), { countryCount: 3, visaCount: 0 })
assert.deepEqual(routeCountrySummary({ ...route, segmentIds: [] }, info, countries), { countryCount: 0, visaCount: 0 })

const props = { route, language: 'en', segmentInfo: info, countries: new Map(), onSelect() {}, onRemoveWaypoint() {} }
const markup = renderToStaticMarkup(React.createElement(PlanRouteTileList, props))
const rows = [...markup.matchAll(/<span class="min-w-0 flex-1"[^>]*>([^<]+)<\/span>/g)].map(match => match[1])
assert.deepEqual(rows, ['Start', 'Waypoint 2', 'End'], 'First waypoint at the top, last waypoint named End')
assert(markup.indexOf('>Start<') < markup.indexOf('>Waypoint 2<') && markup.indexOf('>Waypoint 2<') < markup.indexOf('>End<'))
assert(!/Delete first segment|Delete last segment/.test(markup), 'Segment-end buttons are removed')

const labels = ['en', 'fr', 'de', 'es', 'it', 'nl', 'ru'].map(language => planLabels(language))
for (const item of labels) {
  assert(item.startPoint && item.endPoint && item.countries && item.visas && item.hint && item.routes)
}
// The planner shows a red estimate warning instead of the distance line.
for (const item of labels) assert(item.estimateWarning.length > 40 && item.distance === undefined)
assert(new Set(labels.map(item => item.estimateWarning)).size === 7, 'Every language has its own text')
assert(planLabels('en').estimateWarning.startsWith('Visa information and open/closed status are estimates'))
assert.equal(planLabels('en').routes, 'My trips')
assert.equal(planLabels('en').hint, 'Click on the map to add a start and end point. Drag waypoints to move them; right-click to delete. Drag any point on a route to insert a waypoint. Drag elsewhere or Shift-drag to pan; scroll to zoom.')
console.log('Trip list start/end rows, removed segment buttons, country and visa counts and localized labels checks passed')
