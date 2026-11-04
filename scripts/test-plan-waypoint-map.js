// Exercise map gestures without requiring WebGL or a network connection.
// TS_NODE_PROJECT=scripts/tsconfig.json node -r ts-node/register/transpile-only scripts/test-plan-waypoint-map.js
const assert = require('node:assert/strict')
const Module = require('node:module')
const originalLoad = Module._load
const slots = [], pending = []
let cursor = 0
const hooks = {
  useRef(value) { const index = cursor++; return slots[index] ||= { current: value } },
  useEffect(effect, deps) {
    const index = cursor++, old = slots[index]
    if (!old || deps.some((value, i) => value !== old.deps[i])) {
      pending.push(() => { old?.cleanup?.(); slots[index] = { deps, cleanup: effect() } })
    }
  }
}
class Events {
  constructor() { this.events = new Map() }
  on(name, handler) { const handlers = this.events.get(name) || new Set(); handlers.add(handler); this.events.set(name, handlers); return this }
  off(name, handler) { this.events.get(name)?.delete(handler); return this }
  fire(name, event) { for (const handler of this.events.get(name) || []) handler(event); return this }
  addEventListener(name, handler) { this.on(name, handler) }
  removeEventListener(name, handler) { this.off(name, handler) }
}
class Element extends Events {
  constructor() { super(); this.dataset = {}; this.style = {}; this.attributes = {}; this.children = new Map() }
  setAttribute(key, value) { this.attributes[key] = value }
  querySelector(key) { if (!this.children.has(key)) this.children.set(key, new Element()); return this.children.get(key) }
  closest() { return this.dataset.planWaypoint ? this : null }
}
global.Element = Element
global.document = { createElement: () => new Element() }
global.window = new Events()
let frames = new Map(), frameId = 0, now = 1000
const originalNow = Date.now
Date.now = () => now
global.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId }
global.cancelAnimationFrame = id => frames.delete(id)
const flush = () => { const callbacks = Array.from(frames.values()); frames.clear(); callbacks.forEach(callback => callback()) }
const markers = []
class Marker extends Events {
  constructor(options) { super(); this.element = options.element; markers.push(this) }
  setLngLat(coordinate) { this.coordinate = coordinate; return this }
  getLngLat() { return { lng: this.coordinate[0], lat: this.coordinate[1], wrap() { return this } } }
  getElement() { return this.element }
  addTo() { return this }
  remove() { this.removed = true }
}
Module._load = function(name, parent, main) {
  if (name === 'react') return hooks
  if (name === 'maplibre-gl') return { Marker }
  return originalLoad.call(this, name, parent, main)
}
const { usePlanWaypoints } = require('../src/hooks/usePlanWaypoints')
Module._load = originalLoad
const map = new Events()
let pan = true, redHit = false, segmentsVisible = true
map.dragPan = { isEnabled: () => pan, enable: () => { pan = true }, disable: () => { pan = false } }
map.getLayer = () => ({})
map.getCanvas = () => ({ clientWidth: 500, clientHeight: 300, getBoundingClientRect: () => ({ left: 0, top: 0 }) })
map.project = value => Array.isArray(value) ? { x: value[0], y: value[1] } : { x: value.lng, y: value.lat }
map.unproject = ([lng, lat]) => ({ lng, lat, wrap() { return this } })
map.queryRenderedFeatures = (geometry, options) => (options || geometry).layers.includes('planned-route')
  ? redHit ? [{ properties: { id: 'a' } }] : []
  : segmentsVisible ? [{ properties: { id: 'a' }, geometry: { type: 'LineString', coordinates: [[0, 0], [100, 0]] } }] : []
const ref = { current: map }, calls = [], removed = []
let cancelled = 0
let controls = { route: null, onEdit: (edit, preview = false) => { calls.push({ edit, preview }); return true },
  onRemove: id => removed.push(id), onCancel: () => cancelled++, waypointLabel: 'Waypoint' }
const render = (enabled = true) => { cursor = 0; usePlanWaypoints(ref, true, enabled, true, controls); while (pending.length) pending.shift()() }
const event = (x, y, target = new Element(), shiftKey = false) => ({ point: { x, y }, lngLat: map.unproject([x, y]),
  originalEvent: { target, button: 0, shiftKey }, preventDefault() { this.prevented = true } })
render()
map.fire('click', event(20, 49))
assert.equal(calls.length, 1)
assert.equal(calls[0].edit.type, 'append')
assert.deepEqual(calls[0].edit.coordinate, [20, 49])
map.fire('click', event(20, 51))
assert.equal(calls.length, 2, 'Accept clicks farther than 50 pixels')
controls = { ...controls, route: { id: 'r', segmentIds: ['a'], waypoints: [
  { id: 'w1', coordinate: [20, 10], segmentId: 'a', segmentIndex: 0 },
  { id: 'w2', coordinate: [40, 10], segmentId: 'a', segmentIndex: 0 },
  { id: 'w3', coordinate: [60, 10], segmentId: 'a', segmentIndex: 0 }
] } }
render()
assert.deepEqual(markers.map(marker => marker.getElement().querySelector('[data-flag]').attributes.fill), ['#22c55e', '#ffffff', '#ef4444'])
assert.deepEqual(markers.map(marker => marker.getElement().querySelector('[data-number]').textContent), ['1', '2', '3'])
map.fire('click', event(20, 10, markers[0].getElement()))
assert.equal(calls.length, 2, 'A marker click must not append a waypoint')
markers[1].getElement().fire('contextmenu', { preventDefault() {}, stopPropagation() {} })
assert.deepEqual(removed, ['w2'])
const marker = markers[0]
marker.fire('dragstart'); marker.setLngLat([30, 20]); marker.fire('drag'); flush()
assert.equal(calls.at(-1).preview, true)
assert.equal(calls.at(-1).edit.type, 'move')
marker.fire('dragend')
assert.equal(calls.at(-1).preview, false)
assert.equal(calls.at(-1).edit.waypointId, 'w1')
const count = calls.length
segmentsVisible = false
marker.fire('dragstart'); marker.setLngLat([30, 80]); marker.fire('drag'); flush(); marker.fire('dragend')
assert.equal(calls.length, count, 'Invalid marker drops must not commit edits')
assert.deepEqual(marker.coordinate, [20, 10])
assert.equal(cancelled, 1)
segmentsVisible = true
now += 1000
redHit = true
const down = event(30, 0)
map.fire('mousedown', down)
assert.equal(down.prevented, true)
assert.equal(pan, false)
window.fire('mousemove', { clientX: 40, clientY: 20, preventDefault() {} }); flush()
assert.equal(calls.at(-1).preview, true)
assert.equal(calls.at(-1).edit.type, 'insert')
assert.equal(calls.at(-1).edit.segmentIndex, 0)
const insertedId = calls.at(-1).edit.waypointId
window.fire('mouseup', { clientX: 40, clientY: 20 })
assert.equal(calls.at(-1).preview, false)
assert.equal(calls.at(-1).edit.waypointId, insertedId)
assert.equal(pan, true)
const afterDrag = calls.length
map.fire('click', event(40, 20))
assert.equal(calls.length, afterDrag, 'Suppress the native click after a segment drag')
now += 1000
map.fire('mousedown', event(30, 0, new Element(), true))
assert.equal(pan, true, 'Shift-drag must remain available for panning over the route')
map.fire('mousedown', event(30, 0))
window.fire('mousemove', { clientX: 40, clientY: 20, preventDefault() {} })
segmentsVisible = false
window.fire('mouseup', { clientX: 40, clientY: 80 })
flush()
assert.equal(calls.length, afterDrag, 'An invalid drop cancels even a pending animation-frame preview')
assert.equal(pan, true)
assert.equal(cancelled, 2)
segmentsVisible = true
map.fire('mousedown', event(30, 0))
render(false)
assert.equal(pan, true, 'Leaving plan mode restores pan even during a segment drag')
assert(markers.every(marker => marker.removed))
assert.equal(map.events.get('click').size, 0)
Date.now = originalNow
console.log('Map click tolerance, flag colors, marker dragging, insertion, invalid drops, click suppression and cleanup checks passed')
