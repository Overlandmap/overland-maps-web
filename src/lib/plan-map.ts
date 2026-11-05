import type maplibregl from 'maplibre-gl'
import { ROUTE_SOURCE } from './route-map'

const PLAN_VECTOR_LAYERS = ['planned-route', 'planned-route-points', 'planned-route-selected-outline', 'planned-route-selected-point-outline', 'planned-route-selected', 'planned-route-selected-points'] as const
const PLAN_PARTIAL_LAYERS = ['planned-partial', 'planned-partial-points', 'planned-partial-selected-outline', 'planned-partial-selected-point-outline', 'planned-partial-selected', 'planned-partial-selected-points'] as const
export const PLAN_LAYERS = [...PLAN_VECTOR_LAYERS, ...PLAN_PARTIAL_LAYERS] as const
export const PLAN_PARTIAL_SOURCE = 'planned-route-partials'
const PICK_LAYERS = ['route-land', 'route-ferry', 'route-shipping', 'route-segment-points']

/** Put planned segments above all other map layers, even after a style change. */
export function syncPlanLayers(map: maplibregl.Map, ids: string[], visible: boolean, selectedIds: string[] = [], color = '#ff0000'): void {
  if (!map.getSource(ROUTE_SOURCE)) return
  const filter: maplibregl.ExpressionSpecification = ['in', ['get', 'id'], ['literal', Array.from(new Set(ids))]]
  const layout = { visibility: visible ? 'visible' : 'none' } as const
  if (!map.getLayer(PLAN_LAYERS[0])) map.addLayer({
    id: PLAN_LAYERS[0], type: 'line', source: ROUTE_SOURCE, 'source-layer': 'segments', filter,
    layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ff0000', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 14 / 3, 4, 7, 5, 14, 6, 14, 10, 28] }
  })
  if (!map.getLayer(PLAN_LAYERS[1])) map.addLayer({
    id: PLAN_LAYERS[1], type: 'circle', source: ROUTE_SOURCE, 'source-layer': 'segments',
    filter: ['all', ['==', ['geometry-type'], 'Point'], filter], layout,
    paint: { 'circle-color': '#ff0000', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 10 / 3, 4, 5, 5, 10, 6, 10, 10, 20] }
  })
  map.setFilter(PLAN_LAYERS[0], filter)
  map.setFilter(PLAN_LAYERS[1], ['all', ['==', ['geometry-type'], 'Point'], filter])
  map.setPaintProperty(PLAN_LAYERS[0], 'line-color', color)
  map.setPaintProperty(PLAN_LAYERS[1], 'circle-color', color)
  const routeIds = new Set(ids)
  const selected: maplibregl.ExpressionSpecification = ['in', ['get', 'id'], ['literal', Array.from(new Set(selectedIds.filter(id => routeIds.has(id))))]]
  for (const outline of [true, false]) {
    const lineId = outline ? 'planned-route-selected-outline' : 'planned-route-selected'
    const pointId = outline ? 'planned-route-selected-point-outline' : 'planned-route-selected-points'
    if (!map.getLayer(lineId)) map.addLayer({
      id: lineId, type: 'line', source: ROUTE_SOURCE, 'source-layer': 'segments', filter: selected,
      layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': outline ? '#111827' : '#facc15', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, outline ? 8 : 6, 4, outline ? 11 : 9, 5, outline ? 22 : 18, 6, outline ? 22 : 18, 10, outline ? 42 : 36] }
    })
    if (!map.getLayer(pointId)) map.addLayer({
      id: pointId, type: 'circle', source: ROUTE_SOURCE, 'source-layer': 'segments',
      filter: ['all', ['==', ['geometry-type'], 'Point'], selected], layout,
      paint: { 'circle-color': outline ? '#111827' : '#facc15', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, outline ? 6 : 4, 4, outline ? 8 : 6, 5, outline ? 15 : 12, 6, outline ? 15 : 12, 10, outline ? 27 : 24] }
    })
    map.setFilter(lineId, selected)
    map.setFilter(pointId, ['all', ['==', ['geometry-type'], 'Point'], selected])
  }
  for (const id of PLAN_VECTOR_LAYERS) {
    map.setLayoutProperty(id, 'visibility', layout.visibility)
    map.moveLayer(id)
  }
}

/** Draw endpoint fragments as GeoJSON; the rest continues to use vector tiles. */
export function syncPartialPlanLayers(map: maplibregl.Map, features: GeoJSON.FeatureCollection, visible: boolean, selectedIds: string[] = [], color = '#ff0000'): void {
  if (!map.getSource(ROUTE_SOURCE)) return
  if (!map.getSource(PLAN_PARTIAL_SOURCE)) map.addSource(PLAN_PARTIAL_SOURCE, { type: 'geojson', data: features })
  else (map.getSource(PLAN_PARTIAL_SOURCE) as maplibregl.GeoJSONSource).setData(features)
  const layout = { visibility: visible ? 'visible' : 'none' } as const
  const selected: maplibregl.ExpressionSpecification = ['in', ['get', 'id'], ['literal', Array.from(new Set(selectedIds))]]
  if (!map.getLayer(PLAN_PARTIAL_LAYERS[0])) map.addLayer({
    id: PLAN_PARTIAL_LAYERS[0], type: 'line', source: PLAN_PARTIAL_SOURCE,
    layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ff0000', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 14 / 3, 4, 7, 5, 14, 6, 14, 10, 28] }
  })
  if (!map.getLayer(PLAN_PARTIAL_LAYERS[1])) map.addLayer({
    id: PLAN_PARTIAL_LAYERS[1], type: 'circle', source: PLAN_PARTIAL_SOURCE, filter: ['==', ['geometry-type'], 'Point'], layout,
    paint: { 'circle-color': '#ff0000', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 10 / 3, 4, 5, 5, 10, 6, 10, 10, 20] }
  })
  map.setPaintProperty(PLAN_PARTIAL_LAYERS[0], 'line-color', color)
  map.setPaintProperty(PLAN_PARTIAL_LAYERS[1], 'circle-color', color)
  for (const outline of [true, false]) {
    const lineId = outline ? PLAN_PARTIAL_LAYERS[2] : PLAN_PARTIAL_LAYERS[4]
    const pointId = outline ? PLAN_PARTIAL_LAYERS[3] : PLAN_PARTIAL_LAYERS[5]
    if (!map.getLayer(lineId)) map.addLayer({
      id: lineId, type: 'line', source: PLAN_PARTIAL_SOURCE, filter: selected,
      layout: { ...layout, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': outline ? '#111827' : '#facc15', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, outline ? 8 : 6, 4, outline ? 11 : 9, 5, outline ? 22 : 18, 6, outline ? 22 : 18, 10, outline ? 42 : 36] }
    })
    if (!map.getLayer(pointId)) map.addLayer({
      id: pointId, type: 'circle', source: PLAN_PARTIAL_SOURCE,
      filter: ['all', ['==', ['geometry-type'], 'Point'], selected], layout,
      paint: { 'circle-color': outline ? '#111827' : '#facc15', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, outline ? 6 : 4, 4, outline ? 8 : 6, 5, outline ? 15 : 12, 6, outline ? 15 : 12, 10, outline ? 27 : 24] }
    })
    map.setFilter(lineId, selected)
    map.setFilter(pointId, ['all', ['==', ['geometry-type'], 'Point'], selected])
  }
  for (const id of PLAN_PARTIAL_LAYERS) { map.setLayoutProperty(id, 'visibility', layout.visibility); map.moveLayer(id) }
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay
  const ratio = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - ax - ratio * dx, py - ay - ratio * dy)
}

/** Find the nearest segment among the features rendered in the current view. */
export function closestRenderedSegment(map: maplibregl.Map, x: number, y: number): string | null {
  const layers = PICK_LAYERS.filter(id => map.getLayer(id))
  if (!layers.length) return null
  const features = map.queryRenderedFeatures({ layers })
  let best: string | null = null, distance = Infinity
  for (const feature of features) {
    const id = feature.properties?.id
    if (typeof id !== 'string' || !id) continue
    const geometry = feature.geometry
    const lines: number[][][] = geometry.type === 'LineString' ? [geometry.coordinates] :
      geometry.type === 'MultiLineString' ? geometry.coordinates : geometry.type === 'Point' ? [[geometry.coordinates]] : []
    for (const line of lines) {
      let previous: { x: number; y: number } | null = null
      for (const coordinate of line) {
        const projected = map.project([coordinate[0], coordinate[1]])
        const current = previous ? segmentDistance(x, y, previous.x, previous.y, projected.x, projected.y) : Math.hypot(x - projected.x, y - projected.y)
        if (current <= distance) { best = id; distance = current }
        previous = projected
      }
    }
  }
  return best
}
