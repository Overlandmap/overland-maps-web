// node scripts/test-segment-popup.js
// Segment popup lines per mode, duration for every mode, and localized labels.
require('ts-node').register({ project: 'scripts/tsconfig.json', transpileOnly: true })
const assert = require('node:assert/strict')
const { segmentAttributeLines, segmentDurationLine } = require('../src/lib/segment-popup')

const land = { mode: 'land' }
assert.deepEqual(segmentAttributeLines({ ...land, is_open: 0 }, 'en'), ['Closed'])
assert.deepEqual(segmentAttributeLines({ ...land, is_open: 3 }, 'en'), ['Restricted'])
assert.deepEqual(segmentAttributeLines({ ...land, is_open: 4 }, 'en'), ['Temp. closed'])
assert.deepEqual(segmentAttributeLines({ ...land, is_open: 2 }, 'en'), [], 'Open shows nothing')
assert.deepEqual(segmentAttributeLines({ ...land, is_open: 1 }, 'en'), [], 'Bilateral shows nothing')
assert.deepEqual(segmentAttributeLines({ ...land, is_open: '' }, 'en'), [], 'Empty is_open is not closed')
assert.deepEqual(segmentAttributeLines({ ...land, unpaved: true }, 'en'), ['Unpaved'])
assert.deepEqual(segmentAttributeLines({ ...land, unpaved: false }, 'en'), [], 'Paved shows nothing')
assert.deepEqual(segmentAttributeLines({ ...land, escort: true }, 'en'), ['Escort needed'])
assert.deepEqual(segmentAttributeLines({ ...land, escort: false }, 'en'), [])
assert.deepEqual(segmentAttributeLines({ ...land, permit: true }, 'en'), ['Permit needed'])
assert.deepEqual(segmentAttributeLines({ ...land, permit: null }, 'en'), [])
for (const [speed, label] of [[1, 'Very slow'], [2, 'Slow'], [4, 'Fast']]) {
  assert.deepEqual(segmentAttributeLines({ ...land, road_speed: speed }, 'en'), [label])
}
for (const speed of [null, undefined, 3]) assert.deepEqual(segmentAttributeLines({ ...land, road_speed: speed }, 'en'), [], `road_speed ${speed} shows nothing`)
assert.deepEqual(segmentAttributeLines({ ...land, is_open: 0, unpaved: true, escort: true, permit: true, road_speed: 1 }, 'en'),
  ['Closed', 'Unpaved', 'Escort needed', 'Permit needed', 'Very slow'], 'Land lines keep a fixed order')

for (const [transport, label] of [['roro', 'RoRo'], ['container', 'Container'], ['flight', 'Flight'], ['truck', 'Truck'], ['train', 'Train']]) {
  assert.deepEqual(segmentAttributeLines({ mode: 'shipping', shipping_transport: transport }, 'en'), [label])
}
assert.deepEqual(segmentAttributeLines({ mode: 'shipping' }, 'en'), ['Other'], 'No transport: other')
assert.deepEqual(segmentAttributeLines({ mode: 'shipping', shipping_transport: null }, 'en'), ['Other'], 'A null transport: other')
assert.deepEqual(segmentAttributeLines({ mode: 'shipping', shipping_transport: 'boat' }, 'en'), ['Other'], 'An unknown transport: other')
assert.deepEqual(segmentAttributeLines({ mode: 'shipping', roro: true }, 'en'), ['Other'], 'The old roro field is no longer read')
assert.deepEqual(segmentAttributeLines({ mode: 'shipping', shipping_transport: 'truck', bike_only: true }, 'en'), ['Truck', 'Bikes only'])
assert.deepEqual(segmentAttributeLines({ mode: 'ferry', bike_only: true, driver_excluded: true }, 'en'), ['Driver must travel separately', 'Bikes only'])
assert.deepEqual(segmentAttributeLines({ mode: 'ferry', bike_only: false }, 'en'), [])
assert.deepEqual(segmentAttributeLines({ mode: 'land', bike_only: true }, 'en'), [], 'bike_only does not apply to land')

assert.deepEqual(segmentAttributeLines({ mode: 'ferry', driver_excluded: true }, 'en'), ['Driver must travel separately'])
assert.deepEqual(segmentAttributeLines({ mode: 'ferry', driver_excluded: false }, 'en'), [])
assert.deepEqual(segmentAttributeLines({ mode: 'ferry', driver_included: true }, 'en'), [], 'The old driver_included field is no longer read')

// Length: land only, whole km. Ferry and shipping never show a distance.
assert.deepEqual(segmentAttributeLines({ mode: 'land', segment_length_km: 591.4 }, 'en'), ['Length: 591 km'])
assert.deepEqual(segmentAttributeLines({ mode: 'land', segment_length_km: 591.6 }, 'en'), ['Length: 592 km'])
assert.deepEqual(segmentAttributeLines({ mode: 'land', length_m: 1500 }, 'en'), ['Length: 2 km'], 'Falls back to length_m')
assert.deepEqual(segmentAttributeLines({ mode: 'land', segment_length_km: 1234 }, 'en'), ['Length: 1,234 km'])
assert.deepEqual(segmentAttributeLines({ mode: 'land', segment_length_km: 591, unpaved: true, is_open: 0 }, 'en'), ['Length: 591 km', 'Closed', 'Unpaved'], 'Length comes first')
assert.deepEqual(segmentAttributeLines({ mode: 'ferry', segment_length_km: 178 }, 'en'), [])
assert.deepEqual(segmentAttributeLines({ mode: 'shipping', segment_length_km: 5817, shipping_transport: 'roro' }, 'en'), ['RoRo'])
// The popup never shows an overlanding status or a country.
const everything = segmentAttributeLines({ mode: 'land', segment_length_km: 591, overlanding: 1, countries: 'LBY', country_code: 'LBY' }, 'en')
assert.deepEqual(everything, ['Length: 591 km'])

// Land-only fields do not leak into other modes.
assert.deepEqual(segmentAttributeLines({ mode: 'ferry', is_open: 0, unpaved: true, escort: true, road_speed: 1 }, 'en'), [])
assert.deepEqual(segmentAttributeLines({ mode: 'shipping', is_open: 0, shipping_transport: 'roro', permit: true }, 'en'), ['RoRo'])

// Duration for every mode.
assert.equal(segmentDurationLine({ duration_days: null, duration_hours: null }, 'en'), null)
assert.equal(segmentDurationLine({ duration_days: '', duration_hours: '' }, 'en'), null)
assert.equal(segmentDurationLine({ duration_days: 3 }, 'en'), 'Duration: 3 days')
assert.equal(segmentDurationLine({ duration_hours: 12 }, 'en'), 'Duration: 12 hours')
assert.equal(segmentDurationLine({ duration_days: 3, duration_hours: 12 }, 'en'), 'Duration: 3 days, 12 hours')
assert.equal(segmentDurationLine({ duration_days: 0, duration_hours: null }, 'en'), 'Duration: 0 days', 'Zero is a value')
assert.deepEqual(segmentAttributeLines({ mode: 'land', duration_days: 1 }, 'en'), ['Duration: 1 days'])
assert.deepEqual(segmentAttributeLines({ mode: 'ferry', duration_days: 1 }, 'en'), ['Duration: 1 days'])
assert.deepEqual(segmentAttributeLines({ mode: 'shipping', shipping_transport: 'truck', duration_days: 1 }, 'en'), ['Truck', 'Duration: 1 days'])

for (const language of ['en', 'fr', 'de', 'es', 'it', 'nl', 'ru']) {
  const lines = segmentAttributeLines({ mode: 'land', is_open: 0, unpaved: true, escort: true, permit: true, road_speed: 1, duration_days: 2, duration_hours: 5 }, language)
  assert.equal(lines.length, 6)
  assert(lines.every(line => line.trim().length > 0), `${language} labels are filled`)
  const days = segmentDurationLine({ duration_days: 2, duration_hours: 5 }, language)
  assert(days.includes('2') && days.includes('5'), `${language} duration shows both values`)
}
assert.deepEqual(segmentAttributeLines({ mode: 'land', is_open: 0, unpaved: true }, 'fr'), ['Fermé', 'Non goudronné'])
assert.equal(segmentDurationLine({ duration_days: 2 }, 'fr'), 'Durée: 2 jours')

console.log('Segment popup rules per mode, duration, and localized labels checks passed')
