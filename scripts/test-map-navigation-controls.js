// TS_NODE_PROJECT=scripts/tsconfig.json TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' node -r ts-node/register/transpile-only scripts/test-map-navigation-controls.js
const assert = require('node:assert/strict')
const Module = require('node:module')
const originalLoad = Module._load
let stateIndex = 0
let stateUpdates = []
let savedOverlay
let planOverlay
const hooks = {
  useState(initial) {
    const index = stateIndex++
    return [index === 6 ? true : initial, value => { stateUpdates.push([index, value]) }]
  },
  useRef(initial) { return { current: initial } },
  useEffect() {},
  useCallback(callback) { return callback }
}
require.extensions['.css'] = () => {}
Module._load = function(name, parent, main) {
  if (name === 'react' && /\/(NavigationBar|SimpleMapContainer)\.tsx$/.test(parent?.filename || '')) return hooks
  if (name === '../contexts/LanguageContext') return { useLanguage: () => ({ language: 'en' }) }
  if (name === '../contexts/ColorSchemeContext') return { useColorScheme: () => ({ colorScheme: 'overlanding', setColorScheme() {} }) }
  if (name === 'next/navigation') return { usePathname: () => '/' }
  if (name === '../hooks/useSavedRouteOverlay') return { useSavedRouteOverlay: (...args) => { savedOverlay = args } }
  if (name === '../hooks/usePlanMap') return { usePlanMap: (...args) => { planOverlay = args } }
  if (name === '../hooks/usePlanWaypoints') return { usePlanWaypoints() {} }
  return originalLoad.call(this, name, parent, main)
}
const NavigationBar = require('../src/components/NavigationBar').default
const SimpleMapContainer = require('../src/components/SimpleMapContainer').default
Module._load = originalLoad

function elements(node) {
  if (!node || typeof node !== 'object') return []
  return [node, ...[].concat(node.props?.children || []).flatMap(elements)]
}
function text(node) {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return ''
  return [].concat(node.props?.children || []).map(text).join('')
}
let toggles = 0
stateIndex = 0
const navigation = elements(NavigationBar({ onTogglePlanMode() {}, showSavedRoutes: true, onToggleSavedRoutes: () => { toggles++ } }))
const plan = navigation.find(node => node.type === 'button' && text(node).includes('Plan your overland trip'))
const trips = navigation.find(node => node.type === 'label' && text(node) === 'My trips')
assert(plan && trips)
assert(navigation.indexOf(plan) < navigation.indexOf(trips))
assert.equal(text(trips), 'My trips')
const tripInput = elements(trips).find(node => node.type === 'input' && node.props.type === 'checkbox')
assert.equal(tripInput.props.checked, true)
tripInput.props.onChange()
assert.equal(toggles, 1)
stateIndex = 0
const hiddenTrips = elements(NavigationBar({ onTogglePlanMode() {}, showSavedRoutes: false, onToggleSavedRoutes() {} }))
assert.equal(hiddenTrips.find(node => node.type === 'input' && node.props.type === 'checkbox').props.checked, false)

for (const [planMode, showSavedRoutes] of [[false, false], [false, true], [true, false], [true, true]]) {
  stateIndex = 0
  stateUpdates = []
  const tree = elements(SimpleMapContainer({ planMode, showSavedRoutes }))
  assert.equal(savedOverlay[3], showSavedRoutes)
  assert.equal(planOverlay[2], planMode && showSavedRoutes)
  const routeLabels = tree.filter(node => node.type === 'label' && text(node) === 'Show routes')
  assert.equal(routeLabels.length, planMode ? 0 : 1)
  if (!planMode) {
    const label = routeLabels[0]
    const panel = tree.find(node => node.props?.className === 'p-3')
    assert.equal([].concat(panel.props.children).filter(Boolean).at(-1), label)
    const input = elements(label).find(node => node.type === 'input')
    assert.equal(input.props.checked, true)
    input.props.onChange({ target: { checked: false } })
    assert.deepEqual(stateUpdates, [[3, false]])
  }
}
console.log('Navigation switch, trip visibility and legend placement checks passed')
