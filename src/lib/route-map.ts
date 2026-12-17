import type maplibregl from 'maplibre-gl'

export const ROUTE_SOURCE = 'route-segments'
export const ROUTE_LAYER_IDS = ['route-land-outline', 'route-land-escort-outline', 'route-land-outline-points', 'route-land', 'route-ferry', 'route-shipping', 'route-segment-points', 'route-segment-selected', 'route-segment-selected-point'] as const
export const SAVED_ROUTE_LAYER_IDS = ['saved-user-routes-line', 'saved-user-routes-point'] as const

/** Read the current kilometre field, with a fallback for older archives. */
export function segmentLengthKm(properties: Record<string, unknown>): number | null {
  const kilometres = properties.segment_length_km
  if (typeof kilometres === 'number' && Number.isFinite(kilometres) && kilometres >= 0) return kilometres
  const metres = properties.length_m
  return typeof metres === 'number' && Number.isFinite(metres) && metres >= 0 ? Math.round(metres / 1000) : null
}


/** A segment whose is_open tile property is 0 is closed. A segment without the property is not. */
const CLOSED_SEGMENT: maplibregl.ExpressionSpecification = ['==', ['coalesce', ['get', 'is_open'], -1], 0]
export const CLOSED_SEGMENT_COLOR = '#000000'
function blackIfClosed(color: maplibregl.ExpressionSpecification | string): maplibregl.ExpressionSpecification {
  return ['case', CLOSED_SEGMENT, CLOSED_SEGMENT_COLOR, color]
}
/** Colour of a ferry or shipping line, red when the segment is closed. */
const WATER_COLOR: maplibregl.ExpressionSpecification = ['case', CLOSED_SEGMENT, '#ff0000', '#2563eb']
const LAND_COLOR = blackIfClosed('#ffffff')
const POINT_COLOR: maplibregl.ExpressionSpecification = ['case',
  ['in', ['get', 'mode'], ['literal', ['ferry', 'shipping']]], WATER_COLOR, LAND_COLOR]

function routeSize(base: number): maplibregl.ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'],
    1, base / 3,
    4, base / 2,
    5, base,
    6, base,
    10, base * 2]
}

/** Add only the segment layers: nodes in the same archive are never displayed. */
export function addRouteLayers(map: maplibregl.Map, url: string, visible: boolean, segmentId: string | null = null): void {
  if (!map.getSource(ROUTE_SOURCE)) {
    map.addSource(ROUTE_SOURCE, { type: 'vector', url: `pmtiles://${url}` })
  }
  const layout = { visibility: visible ? 'visible' : 'none' } as const
  const base = { source: ROUTE_SOURCE, 'source-layer': 'segments' } as const
  // Land is a white line over a black outline.
  // Dash lengths are scaled because MapLibre measures them in line widths.
  const layers: maplibregl.LayerSpecification[] = [
    { ...base, id: 'route-land-outline', type: 'line',
      filter: ['all', ['==', ['get', 'mode'], 'land'], ['!=', ['get', 'escort'], true]],
      layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#000000', 'line-width': routeSize(7) } },
    { ...base, id: 'route-land-escort-outline', type: 'line',
      filter: ['all', ['==', ['get', 'mode'], 'land'], ['==', ['get', 'escort'], true]],
      layout: { ...layout, 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#000000', 'line-width': routeSize(7), 'line-dasharray': [1, 1] } },
    { ...base, id: 'route-land-outline-points', type: 'circle',
      filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'mode'], 'land']], layout,
      paint: { 'circle-color': '#000000', 'circle-radius': routeSize(5) } },
    { ...base, id: 'route-land', type: 'line', filter: ['==', ['get', 'mode'], 'land'],
      layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': LAND_COLOR, 'line-width': routeSize(3) } },
    { ...base, id: 'route-ferry', type: 'line', filter: ['==', ['get', 'mode'], 'ferry'],
      layout: { ...layout, 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': WATER_COLOR, 'line-width': routeSize(3), 'line-dasharray': [3, 2] } },
    { ...base, id: 'route-shipping', type: 'line', filter: ['==', ['get', 'mode'], 'shipping'],
      layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': WATER_COLOR, 'line-width': routeSize(3), 'line-dasharray': [0.2, 2] } },
    { ...base, id: 'route-segment-points', type: 'circle',
      filter: ['==', ['geometry-type'], 'Point'], layout,
      paint: { 'circle-color': POINT_COLOR, 'circle-radius': routeSize(3) } },
    { ...base, id: 'route-segment-selected', type: 'line',
      filter: ['==', ['get', 'id'], segmentId || ''],
      layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#000000', 'line-width': routeSize(7) } },
    { ...base, id: 'route-segment-selected-point', type: 'circle',
      filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'id'], segmentId || '']], layout,
      paint: { 'circle-color': '#000000', 'circle-radius': routeSize(5) } }
  ]
  const before = map.getLayer('border_post') ? 'border_post' : undefined
  for (const layer of layers) {
    if (!map.getLayer(layer.id)) map.addLayer(layer, before)
    else map.setLayoutProperty(layer.id, 'visibility', layout.visibility)
  }
}

/** Style diffs can remove custom layers without firing style.load. */
export function setRouteAwareStyle(map: maplibregl.Map, styleUrl: string): void {
  map.setStyle(styleUrl, { diff: false })
}

export function orderRouteLayers(map: maplibregl.Map, planMode = false): void {
  const before = map.getLayer('border_post') ? 'border_post' : undefined
  for (const id of ROUTE_LAYER_IDS) {
    if (map.getLayer(id)) map.moveLayer(id, before)
  }
  if (!planMode) {
    for (const id of SAVED_ROUTE_LAYER_IDS) {
      if (map.getLayer(id)) map.moveLayer(id, before)
    }
  }
  // The user's planned route remains above every other overlay.
  for (const id of ['planned-route', 'planned-route-points']) {
    if (map.getLayer(id)) map.moveLayer(id)
  }
}

export function setHighlightedSegment(map: maplibregl.Map, segmentId: string | null): void {
  const filter: maplibregl.ExpressionSpecification = ['==', ['get', 'id'], segmentId || '']
  if (map.getLayer('route-segment-selected')) map.setFilter('route-segment-selected', filter)
  if (map.getLayer('route-segment-selected-point')) {
    map.setFilter('route-segment-selected-point', ['all', ['==', ['geometry-type'], 'Point'], filter])
  }
}

