'use client'
import { useEffect, useRef, type RefObject } from 'react'
import type maplibregl from 'maplibre-gl'
import type { PlannedRoute } from '../lib/route-planner'
import { SAVED_ROUTE_LAYER_IDS } from '../lib/route-map'

const SOURCE = 'saved-user-routes'
const [LINE, POINT] = SAVED_ROUTE_LAYER_IDS

export function savedRouteFeatures(routes: PlannedRoute[], visible: boolean, activePlanId?: string | null): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature<GeoJSON.LineString | GeoJSON.Point>[] = []
  if (visible) for (const route of routes) {
    if (route.visible === false || route.id === activePlanId || !route.displayGeometry) continue
    for (const feature of route.displayGeometry.features) features.push({ ...feature, properties: { ...feature.properties, routeId: route.id, color: route.color || '#ff0000' } })
  }
  return { type: 'FeatureCollection', features }
}

/** Render persisted trip geometry independently of the source route archive. */
export function useSavedRouteOverlay(mapRef: RefObject<maplibregl.Map | null>, loaded: boolean,
  routes: PlannedRoute[], visible: boolean, activePlanId: string | null | undefined, planMode: boolean): void {
  const current = useRef({ routes, visible, activePlanId })
  current.current = { routes, visible, activePlanId }
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loaded) return
    const sync = () => {
      try {
        draw()
      } catch (error) {
        // setStyle() has just replaced the style (for example when switching from the climate
        // map while entering or leaving plan mode). The style.load listener below runs this
        // again once the new style is ready.
        if (error instanceof Error && error.message.includes('not done loading')) return
        throw error
      }
    }
    const draw = () => {
      const data = savedRouteFeatures(current.current.routes, current.current.visible, current.current.activePlanId)
      if (!map.getSource(SOURCE)) map.addSource(SOURCE, { type: 'geojson', data })
      else (map.getSource(SOURCE) as maplibregl.GeoJSONSource).setData(data)
      if (!map.getLayer(LINE)) map.addLayer({ id: LINE, type: 'line', source: SOURCE,
        filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 4, 5, 10, 10, 20] } })
      if (!map.getLayer(POINT)) map.addLayer({ id: POINT, type: 'circle', source: SOURCE,
        filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': ['get', 'color'], 'circle-radius': 5 } })
      const before = !planMode && map.getLayer('border_post') ? 'border_post' : undefined
      map.moveLayer(LINE, before); map.moveLayer(POINT, before)
    }
    const enter = () => { if (!planMode) map.getCanvas().style.cursor = 'pointer' }
    const leave = () => { map.getCanvas().style.cursor = '' }
    sync(); map.on('style.load', sync)
    for (const id of SAVED_ROUTE_LAYER_IDS) {
      map.on('mouseenter', id, enter)
      map.on('mouseleave', id, leave)
    }
    return () => {
      map.off('style.load', sync)
      for (const id of SAVED_ROUTE_LAYER_IDS) {
        map.off('mouseenter', id, enter)
        map.off('mouseleave', id, leave)
      }
    }
  }, [mapRef, loaded, planMode])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loaded || !map.getSource(SOURCE)) return
    ;(map.getSource(SOURCE) as maplibregl.GeoJSONSource).setData(savedRouteFeatures(routes, visible, activePlanId))
  }, [mapRef, loaded, routes, visible, activePlanId])
}
