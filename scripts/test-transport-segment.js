// node scripts/test-transport-segment.js
// Ferry and shipping viewer rows: which fields show, their order, null handling, and the closed swatch.
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true })
const assert = require('node:assert/strict')
const { transportRows, transportIsClosed } = require('../src/lib/transport-segment')
const { getRoutePopupLabels } = require('../src/lib/i18n')
const { parseTripShare } = require('../src/lib/trip-share')

const labels = getRoutePopupLabels('en')

// Ferry: comment, bike only, driver must travel separately. Null fields are not shown.
assert.deepEqual(transportRows({ mode: 'ferry' }, 'ferry', 'en'), [])
assert.deepEqual(transportRows({ mode: 'ferry', comment: '  Book ahead  ', bike_only: true, driver_excluded: false }, 'ferry', 'en'), [
  { label: 'Comment', value: 'Book ahead', multiline: true },
  { label: 'Bikes only', value: 'Yes' },
  { label: 'Driver must travel separately', value: 'No' }
])
assert.deepEqual(transportRows({ mode: 'ferry', driver_excluded: true, comment: '   ' }, 'ferry', 'en'), [
  { label: 'Driver must travel separately', value: 'Yes' }
], 'A blank comment is not shown')
assert.equal(transportRows({ mode: 'ferry', bike_only: false }, 'ferry', 'en')[0].value, 'No', 'False is a value, not a null')

// Shipping: comment, transport (null = other), bike only. Transport is always shown.
assert.deepEqual(transportRows({ mode: 'shipping' }, 'shipping', 'en'), [{ label: labels.transport, value: 'Other' }])
const shipping = transportRows({ mode: 'shipping', comment: 'Ramp at gate 3', shipping_transport: 'roro', bike_only: false }, 'shipping', 'en')
assert.deepEqual(shipping, [
  { label: 'Comment', value: 'Ramp at gate 3', multiline: true },
  { label: labels.transport, value: 'RoRo' },
  { label: 'Bikes only', value: 'No' }
])
assert.deepEqual(transportRows({ mode: 'shipping', comment: '   ' }, 'shipping', 'en'), [
  { label: labels.transport, value: 'Other' }
], 'A blank shipping comment is not shown')
for (const [value, text] of [['container', 'Container'], ['flight', 'Flight'], ['truck', 'Truck'], ['train', 'Train']]) {
  assert.equal(transportRows({ shipping_transport: value }, 'shipping', 'en')[0].value, text)
}
// Driver fields never appear on shipping, and transport never appears on ferries.
assert.deepEqual(transportRows({ mode: 'shipping', driver_excluded: true }, 'shipping', 'en').map(row => row.label), [labels.transport])
assert.deepEqual(transportRows({ mode: 'ferry', shipping_transport: 'roro' }, 'ferry', 'en'), [])

// Closed swatch: explicit status 0 is closed for ferries and shipping.
assert.equal(transportIsClosed({ mode: 'ferry', is_open: 0 }), true)
assert.equal(transportIsClosed({ mode: 'shipping', is_open: 0 }), true)
assert.equal(transportIsClosed({ mode: 'shipping', is_open: 4 }), false)
assert.equal(transportIsClosed({ mode: 'ferry', is_open: 2 }), false)
assert.equal(transportIsClosed({}), false)

// Every language has the viewer labels.
for (const language of ['en', 'fr', 'de', 'es', 'it', 'nl', 'ru']) {
  const rows = transportRows({ comment: 'x', shipping_transport: 'train', bike_only: true, driver_excluded: true }, 'ferry', language)
  assert.equal(rows.length, 3)
  for (const row of rows) assert(row.label.length > 0 && row.value.length > 0, `${language} ${row.label}`)
  assert.notEqual(transportRows({ bike_only: true }, 'ferry', language)[0].value, transportRows({ bike_only: false }, 'ferry', language)[0].value)
}

// The link to a segment is a plain shipping or ferry path; a trip link is unaffected.
assert.equal(parseTripShare('?name=x'), null)

console.log('Ferry and shipping viewer rows, null handling, closed swatch and labels checks passed')
