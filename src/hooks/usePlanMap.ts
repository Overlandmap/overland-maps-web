'use client'
import { useEffect, useRef, type RefObject } from 'react'
import type maplibregl from 'maplibre-gl'
import { syncPlanLayers, syncPartialPlanLayers } from '../lib/plan-map'

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

export function usePlanMap(mapRef: RefObject<maplibregl.Map | null>, isLoaded: boolean, enabled: boolean,
  segmentIds: string[], selectedIds: string[] = [], partials: GeoJSON.FeatureCollection = EMPTY, color = '#ff0000'): void {
  const current = useRef({ enabled, segmentIds, selectedIds, partials, color })
  current.current = { enabled, segmentIds, selectedIds, partials, color }

  useEffect(() => {
    const map = mapRef.current
    if (!map || !isLoaded) return
    const sync = () => {
      syncPlanLayers(map, current.current.segmentIds, current.current.enabled, current.current.selectedIds, current.current.color)
      syncPartialPlanLayers(map, current.current.partials, current.current.enabled, current.current.selectedIds, current.current.color)
    }
    sync()
    map.on('style.load', sync)
    return () => { map.off('style.load', sync) }
  }, [mapRef, isLoaded])

  useEffect(() => {
    const map = mapRef.current
    if (map && isLoaded) {
      syncPlanLayers(map, segmentIds, enabled, selectedIds, color)
      syncPartialPlanLayers(map, partials, enabled, selectedIds, color)
    }
  }, [mapRef, isLoaded, enabled, segmentIds, selectedIds, partials, color])

}
