'use client'
import { useEffect, useState } from 'react'
import type { IndexedGraph, PlannedRoute } from '../lib/route-planner'
import { RouteGeometryStore, trimRouteGeometry, type TrimmedRoute } from '../lib/route-geometry'

/** Load only the current route's endpoint segments; cached geometry is reused during drags. */
export function usePlanRouteGeometry(enabled: boolean, ready: boolean, route: PlannedRoute | null,
  graph: IndexedGraph | null, store: RouteGeometryStore | null): { trimmed: TrimmedRoute | null; loading: boolean; error: boolean; revision: number } {
  const [revision, setRevision] = useState(0)
  const [failed, setFailed] = useState(false)
  const ids = route?.segmentIds || []
  const first = ids[0], last = ids[ids.length - 1]
  useEffect(() => {
    if (!enabled || !ready || !route || !ids.length || !graph || !store) return
    const segments = Array.from(new Set([first, last])).map(id => graph.segments.get(id))
    if (segments.some(segment => !segment)) { setFailed(true); return }
    if (segments.every(segment => store.peek(segment!.id))) {
      graph.geometries ||= new Map()
      segments.forEach(segment => graph.geometries!.set(segment!.id, store.peek(segment!.id)!))
      setFailed(false); return
    }
    let active = true
    setFailed(false)
    Promise.all(segments.map(segment => store.get(segment!))).then(geometries => {
      if (active) {
        graph.geometries ||= new Map()
        segments.forEach((segment, index) => graph.geometries!.set(segment!.id, geometries[index]))
        setRevision(value => value + 1)
      }
    }).catch(error => {
      console.error('Could not load route endpoint geometry:', error)
      if (active) setFailed(true)
    })
    return () => { active = false }
  }, [enabled, ready, route, graph, store, first, last])
  if (!enabled || !ready || !route || !graph) return { trimmed: null, loading: false, error: false, revision }
  if (!ids.length) return { trimmed: trimRouteGeometry(route, graph, new Map()), loading: false, error: false, revision }
  if (!store) return { trimmed: null, loading: false, error: true, revision }
  const firstGeometry = store.peek(first), lastGeometry = store.peek(last)
  if (!firstGeometry || !lastGeometry) return { trimmed: null, loading: !failed, error: failed, revision }
  try {
    return { trimmed: trimRouteGeometry(route, graph, new Map([[first, firstGeometry], [last, lastGeometry]])), loading: false, error: false, revision }
  } catch (error) {
    console.error('Could not trim route endpoint geometry:', error)
    return { trimmed: null, loading: false, error: true, revision }
  }
}
