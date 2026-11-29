'use client'
import { useEffect, useRef, type RefObject } from 'react'
import maplibregl from 'maplibre-gl'
import { closestRenderedSegment, PLAN_LAYERS } from '../lib/plan-map'
import { SAVED_ROUTE_LAYER_IDS } from '../lib/route-map'
import type { PlannedRoute, RouteCoordinate } from '../lib/route-planner'
import type { WaypointEdit } from '../lib/waypoint-routing'

export interface PlanWaypointControls {
  route: PlannedRoute | null
  onEdit: (edit: WaypointEdit, preview?: boolean) => boolean
  onRemove: (id: string) => void
  onCancel: () => void
  waypointLabel: string
}

const newId = () => typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `waypoint-${Date.now()}-${Math.random().toString(36).slice(2)}`
const coordinate = (point: maplibregl.LngLat): RouteCoordinate => { const p = point.wrap(); return [p.lng, p.lat] }

export function usePlanWaypoints(mapRef: RefObject<maplibregl.Map | null>, loaded: boolean,
  enabled: boolean, ready: boolean, controls: PlanWaypointControls): void {
  const current = useRef(controls)
  current.current = controls
  const markers = useRef(new Map<string, maplibregl.Marker>())
  const dragging = useRef<string | null>(null)
  const suppressedUntil = useRef(0)
  const frame = useRef<number | null>(null)
  const handlers = useRef<{ previewMarker: (id: string, marker: maplibregl.Marker, commit: boolean) => void } | null>(null)

  useEffect(() => {
    const map = mapRef.current
    if (!map || !loaded || !enabled || !ready) return
    let gesture: { start: { x: number; y: number }; index: number; id: string; moved: boolean; pan: boolean } | null = null
    const cancelFrame = () => { if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null }
    const preview = (edit: WaypointEdit) => {
      cancelFrame()
      frame.current = requestAnimationFrame(() => { frame.current = null; current.current.onEdit(edit, true) })
    }
    const restorePan = () => { if (gesture?.pan) map.dragPan.enable() }
    const hitMarker = (event: Event) => event.target instanceof Element && !!event.target.closest('[data-plan-waypoint]')
    const pick = (point: { x: number; y: number }) => closestRenderedSegment(map, point.x, point.y)
    const click = (event: maplibregl.MapMouseEvent) => {
      if (Date.now() < suppressedUntil.current || gesture?.moved || hitMarker(event.originalEvent)) return
      const savedLayers = SAVED_ROUTE_LAYER_IDS.filter(id => map.getLayer(id))
      const clickedOtherRoute = savedLayers.length > 0 &&
        map.queryRenderedFeatures(event.point, { layers: savedLayers }).some(feature => typeof feature.properties?.routeId === 'string')
      if (clickedOtherRoute) return
      const segmentId = pick(event.point)
      if (segmentId) current.current.onEdit({ type: 'append', waypointId: newId(), segmentId, coordinate: coordinate(event.lngLat) })
    }
    const down = (event: maplibregl.MapMouseEvent) => {
      if (event.originalEvent.button !== 0 || event.originalEvent.shiftKey || hitMarker(event.originalEvent)) return
      const layers = PLAN_LAYERS.filter(id => map.getLayer(id))
      if (!layers.length) return
      const feature = map.queryRenderedFeatures(event.point, { layers }).find(item => typeof item.properties?.id === 'string')
      const index = current.current.route?.segmentIds.indexOf(feature?.properties?.id) ?? -1
      if (index < 0) return
      event.preventDefault()
      gesture = { start: event.point, index, id: newId(), moved: false, pan: map.dragPan.isEnabled() }
      map.dragPan.disable()
    }
    const position = (event: MouseEvent) => {
      const bounds = map.getCanvas().getBoundingClientRect()
      return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    }
    const dragEdit = (event: MouseEvent): WaypointEdit | null => {
      if (!gesture) return null
      const point = position(event), canvas = map.getCanvas()
      if (point.x < 0 || point.y < 0 || point.x > canvas.clientWidth || point.y > canvas.clientHeight) return null
      const segmentId = pick(point)
      return segmentId ? { type: 'insert', waypointId: gesture.id, segmentId, segmentIndex: gesture.index,
        coordinate: coordinate(map.unproject([point.x, point.y])) } : null
    }
    const move = (event: MouseEvent) => {
      if (!gesture) return
      const point = position(event)
      if (!gesture.moved && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < 3) return
      gesture.moved = true
      event.preventDefault()
      const edit = dragEdit(event)
      if (edit) preview(edit)
    }
    const up = (event: MouseEvent) => {
      if (!gesture) return
      cancelFrame()
      if (gesture.moved) {
        suppressedUntil.current = Date.now() + 400
        const edit = dragEdit(event)
        if (!edit || !current.current.onEdit(edit)) current.current.onCancel()
      }
      restorePan(); gesture = null
    }
    const cancel = () => {
      cancelFrame(); restorePan(); gesture = null
      current.current.onCancel()
    }
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape' && gesture) cancel() }
    handlers.current = {
      previewMarker: (id, marker, commit) => {
        const lngLat = marker.getLngLat(), point = map.project(lngLat), segmentId = pick(point)
        const edit: WaypointEdit | null = segmentId ? { type: 'move', waypointId: id, coordinate: coordinate(lngLat), segmentId } : null
        if (commit) {
          cancelFrame()
          suppressedUntil.current = Date.now() + 400
          if (!edit || !current.current.onEdit(edit)) {
            current.current.onCancel()
            const original = current.current.route?.waypoints?.find(point => point.id === id)
            if (original) marker.setLngLat(original.coordinate)
          }
          dragging.current = null
        } else if (edit) preview(edit)
      }
    }
    map.on('click', click)
    map.on('mousedown', down)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', keydown)
    return () => {
      cancel()
      handlers.current = null; dragging.current = null
      map.off('click', click); map.off('mousedown', down)
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      window.removeEventListener('blur', cancel); window.removeEventListener('keydown', keydown)
      markers.current.forEach(marker => marker.remove()); markers.current.clear()
    }
  }, [mapRef, loaded, enabled, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !loaded || !enabled || !ready) return
    const points = controls.route?.waypoints || []
    const ids = new Set(points.map(point => point.id))
    markers.current.forEach((marker, id) => { if (!ids.has(id)) { marker.remove(); markers.current.delete(id) } })
    points.forEach((point, index) => {
      let marker = markers.current.get(point.id)
      if (!marker) {
        const element = document.createElement('button')
        element.type = 'button'
        element.dataset.planWaypoint = point.id
        element.style.cssText = 'width:32px;height:38px;padding:0;border:0;background:transparent;cursor:grab;filter:drop-shadow(0 1px 2px #0008)'
        element.innerHTML = '<svg width="32" height="38" viewBox="0 0 32 38" aria-hidden="true"><path d="M5 36V3" stroke="#1f2937" stroke-width="3"/><path data-flag d="M6 3H29L23 12L29 21H6Z" stroke="#1f2937" stroke-width="1.5"/><text data-number x="16" y="16" text-anchor="middle" font-size="10" font-weight="bold" font-family="sans-serif"/></svg>'
        element.addEventListener('click', event => { event.stopPropagation(); event.preventDefault() })
        element.addEventListener('contextmenu', event => {
          event.preventDefault(); event.stopPropagation(); current.current.onRemove(point.id)
        })
        element.addEventListener('keydown', event => {
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); current.current.onRemove(point.id) }
        })
        marker = new maplibregl.Marker({ element, draggable: true, anchor: 'bottom-left', offset: [-5, 2] }).setLngLat(point.coordinate).addTo(map)
        const existing = marker
        marker.on('dragstart', () => { dragging.current = point.id })
        marker.on('drag', () => handlers.current?.previewMarker(point.id, existing, false))
        marker.on('dragend', () => handlers.current?.previewMarker(point.id, existing, true))
        markers.current.set(point.id, marker)
      }
      const element = marker.getElement()
      const title = `${controls.waypointLabel} ${index + 1}`
      element.setAttribute('aria-label', title); element.title = title
      element.querySelector('[data-flag]')?.setAttribute('fill', index === 0 ? '#22c55e' : index === points.length - 1 ? '#ef4444' : '#ffffff')
      const number = element.querySelector('[data-number]')
      if (number) number.textContent = String(index + 1)
      if (dragging.current !== point.id) marker.setLngLat(point.coordinate)
    })
  }, [mapRef, loaded, enabled, ready, controls.route, controls.waypointLabel])
}
