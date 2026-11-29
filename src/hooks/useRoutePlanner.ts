'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { indexPlannerGraph, routeIsConnected, updateRouteDistances, migratePlannedRoutes, type IndexedGraph, type PlannedRoute, type PlannerGraph } from '../lib/route-planner'
import { editRouteWaypoint, initializeRouteWaypoints, removeRouteWaypoint, trimRouteSegment, replanWithRestrictions, replanRouteEndpoints, type WaypointEdit } from '../lib/waypoint-routing'
import { readPlannedRoutes, writePlannedRoutes, removePlannedRoute } from '../lib/route-storage'
import { RouteHistory } from '../lib/route-history'
import { blockedCountryReason, borderPostBlocksRouting, DEFAULT_ROUTING_RESTRICTIONS, routeAllowed, type RoutingRestrictions, type BlockedCountryReason } from '../lib/routing-restrictions'
import { loadCountryData } from '../lib/data-loader'
import { loadBorderPosts } from '../lib/border-post-data'
import { planRoutingLabels } from '../lib/plan-routing-i18n'
import type { SupportedLanguage } from '../lib/i18n'
import { displayGeometryKey, fullRouteGeometry, RouteGeometryStore, trimRouteGeometry } from '../lib/route-geometry'
import { usePlanRouteGeometry } from './usePlanRouteGeometry'
import { routeUrls } from '../lib/route-urls'
import { loadAllGeometries, recoverRoutes, routeNeedsRecovery } from '../lib/route-recovery'
import { buildSharedTrip, type TripShareParams } from '../lib/trip-share'
import { planLabels } from '../lib/plan-i18n'
import { calculateItineraryBounds } from '../lib/geometry-utils'

const newId = () => typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `route-${Date.now()}-${Math.random().toString(36).slice(2)}`
/** Restrictions a trip was planned with. Trips saved before this field existed use the defaults. */
const tripRestrictions = (route?: PlannedRoute | null): RoutingRestrictions => route?.restrictions ? { ...route.restrictions } : { ...DEFAULT_ROUTING_RESTRICTIONS }
const distanceKey = (route: PlannedRoute) => JSON.stringify([route.segmentIds, route.startNode, route.endNode,
  route.waypoints?.[0], route.waypoints?.[route.waypoints.length - 1]])

export function useRoutePlanner(enabled: boolean, language: SupportedLanguage = 'en') {
  const strings = planRoutingLabels(language)
  const staleRoutesLabel = useRef(strings.staleRoutes)
  staleRoutesLabel.current = strings.staleRoutes
  const [routes, setRoutes] = useState<PlannedRoute[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [preview, setPreview] = useState<PlannedRoute | null>(null)
  const [restrictions, setRestrictions] = useState<RoutingRestrictions>({ ...DEFAULT_ROUTING_RESTRICTIONS })
  const restrictionsRef = useRef(restrictions)
  restrictionsRef.current = restrictions
  // Switch the restriction flags to the values stored in a trip.
  const applyTripRestrictions = useCallback((route?: PlannedRoute | null) => {
    const next = tripRestrictions(route)
    restrictionsRef.current = next
    setRestrictions(next)
  }, [])
  // A trip opened from a shared link, waiting for the network to load before it is calculated.
  const [pendingImport, setPendingImport] = useState<TripShareParams | null>(null)
  const importInProgress = useRef(false)
  const importFailedLabel = useRef(planLabels(language).importFailed)
  importFailedLabel.current = planLabels(language).importFailed
  const [blockedRequest, setBlockedRequest] = useState<{ reason: BlockedCountryReason; edit: WaypointEdit; routeId: string | null } | null>(null)
  const graph = useRef<IndexedGraph | null>(null)
  const geometryStore = useRef<RouteGeometryStore | null>(null)
  const geometryVersion = useRef('')
  const pendingEndpointOptimization = useRef<string | null>(null)
  const routesRef = useRef<PlannedRoute[]>([])
  const activeRef = useRef<string | null>(null)
  const history = useRef(new RouteHistory())
  const loaded = useRef(false)

  useEffect(() => {
    try {
      const parsed = readPlannedRoutes(localStorage)
      routesRef.current = parsed
      setRoutes(parsed)
      if (parsed.length) { activeRef.current = parsed[0].id; setActiveId(parsed[0].id); applyTripRestrictions(parsed[0]) }
    } catch (err) {
      console.error('Could not load saved routes:', err)
      setError('Saved routes could not be read. They have not been overwritten.')
      return
    }
    loaded.current = true
    setSaved(true)
  }, [applyTripRestrictions])

  // Non-user updates (migration and undo) pass no action and do not add history.
  const update = useCallback((next: PlannedRoute[], nextActiveId: string | null, action?: string) => {
    if (!loaded.current) return
    setPreview(null)
    if (action) {
      history.current.record({ routes: routesRef.current, activeId: activeRef.current }, action)
      setCanUndo(history.current.canUndo)
    }
    const withDistances = next.map(original => {
      let route = original
      if (geometryVersion.current && route.displayGeometry && route.displayGeometryKey !== displayGeometryKey(route, geometryVersion.current)) {
        const { displayGeometry: _geometry, displayGeometryKey: _key, ...rest } = route
        route = rest
      } else if (!route.displayGeometry) {
        const cached = routesRef.current.find(item => item.id === route.id)
        if (cached?.displayGeometry && cached.displayGeometryKey === displayGeometryKey(route, geometryVersion.current)) {
          route = { ...route, displayGeometry: cached.displayGeometry, displayGeometryKey: cached.displayGeometryKey }
        }
      }
      if (!route.segmentIds.length) return route.distance_m === 0 ? route : { ...route, distance_m: 0 }
      const first = geometryStore.current?.peek(route.segmentIds[0])
      const last = geometryStore.current?.peek(route.segmentIds[route.segmentIds.length - 1])
      if (graph.current && first && last && route.waypoints?.length) {
        try {
          const measured = trimRouteGeometry(route, graph.current, new Map([[route.segmentIds[0], first], [route.segmentIds[route.segmentIds.length - 1], last]])).distance_m
          return route.distance_m === measured ? route : { ...route, distance_m: measured }
        } catch { /* Preserve the route even if its geometry is unavailable. */ }
      }
      const previous = routesRef.current.find(item => item.id === route.id)
      if (previous && distanceKey(previous) === distanceKey(route) && previous.distance_m !== undefined) {
        return route.distance_m === previous.distance_m ? route : { ...route, distance_m: previous.distance_m }
      }
      const { distance_m: _unmeasured, ...unmeasured } = route
      return unmeasured
    })
    routesRef.current = withDistances
    activeRef.current = nextActiveId
    setRoutes(withDistances)
    setActiveId(nextActiveId)
    try { writePlannedRoutes(localStorage, withDistances); setSaved(true) }
    catch (err) { console.error('Could not save route:', err); setSaved(false); setError('Could not save routes on this device.') }
  }, [])

  const needsSavedGeometry = routes.some(route => route.segmentIds.length > 0 && !route.displayGeometry)
  useEffect(() => {
    if ((!enabled && !needsSavedGeometry) || graph.current) return
    const urls = routeUrls()
    const controller = new AbortController()
    setReady(false)
    if (loaded.current) setError(null)
    Promise.all([
      fetch(urls.graph, { signal: controller.signal }).then(response => { if (!response.ok) throw new Error(`Graph HTTP ${response.status}`); return response.json() as Promise<PlannerGraph> }),
      fetch(urls.tracks, { signal: controller.signal }).then(response => { if (!response.ok) throw new Error(`Track index HTTP ${response.status}`); return response.json() }),
      loadCountryData().catch(() => null),
      loadBorderPosts()
    ]).then(([data, tracks, countryData, borderPosts]) => {
      if (data.archive_sha256 && tracks.archive_sha256 && data.archive_sha256 !== tracks.archive_sha256) throw new Error('Route graph does not match the displayed archive index')
      const indexed = indexPlannerGraph(data)
      if (!Object.keys(borderPosts).length) throw new Error('Border post statuses are unavailable')
      indexed.closedBorderNodes = new Set(Array.from(indexed.adjacency.keys()).filter(node => {
        const post = borderPosts[indexed.borderPostNodes?.get(node) || node]
        return borderPostBlocksRouting(post?.is_open)
      }))
      graph.current = indexed
      geometryVersion.current = data.geometry_sha256 || ''
      geometryStore.current = data.geometry_sha256 ? new RouteGeometryStore(urls.geometry, data.geometry_sha256) : null
      pendingEndpointOptimization.current = activeRef.current
      if (countryData) {
        const statuses = new Map<string, number>()
        countryData.countries.forEach(country => {
          const status = country.parameters?.overlanding
          if (typeof status !== 'number') return
          for (const code of [country.id, country.parameters?.adm0_a3, country.iso_a3]) {
            if (typeof code === 'string') statuses.set(code.trim().toUpperCase(), status)
          }
        })
        graph.current.countryStatuses = statuses
      }
      // Populate totals for legacy saved routes and refresh them if the graph changed.
      const refreshed = updateRouteDistances(migratePlannedRoutes(routesRef.current, graph.current)
        .map(route => initializeRouteWaypoints(route, graph.current!)), graph.current)
      const publish = (next: PlannedRoute[]) => {
        if (loaded.current && next.some((route, index) => route !== routesRef.current[index])) {
          routesRef.current = next
          setRoutes(next)
          try { writePlannedRoutes(localStorage, next); setSaved(true) }
          catch (err) { console.warn('Could not persist migrated route metadata:', err) }
        }
      }
      const indexedGraph = graph.current, store = geometryStore.current
      if (!refreshed.some(route => routeNeedsRecovery(route, indexedGraph)) || !store) {
        publish(refreshed)
        setReady(true)
        return
      }
      // The network was regenerated and some saved routes refer to segments it no longer has:
      // match their waypoints to the nearest current segments and recalculate the path.
      return loadAllGeometries(Array.from(indexedGraph.segments.values()), segment => store.get(segment)).then(geometries => {
        const result = recoverRoutes(refreshed, indexedGraph, geometries)
        publish(result.routes)
        if (result.failed.length) {
          const names = result.failed.map(id => refreshed.find(route => route.id === id)?.name || id).join(', ')
          setError(`${staleRoutesLabel.current} ${names}`)
        }
        setReady(true)
      }).catch(err => {
        console.error('Could not recalculate saved routes:', err)
        publish(refreshed)
        setReady(true)
      })
    }).catch(err => {
      if (err.name !== 'AbortError') { console.error('Could not load route graph:', err); setError('Could not load the route graph or border-post statuses. Check the route files and border-post data.') }
    })
    return () => controller.abort()
  }, [enabled, needsSavedGeometry])

  const selectRoute = useCallback((id: string) => {
    pendingEndpointOptimization.current = id
    setBlockedRequest(null)
    setPreview(null)
    history.current.finishAction()
    activeRef.current = id; setActiveId(id); setError(null)
    applyTripRestrictions(routesRef.current.find(route => route.id === id))
  }, [applyTripRestrictions])
  const newRoute = useCallback(() => {
    if (!loaded.current) return
    setBlockedRequest(null)
    const route: PlannedRoute = { id: newId(), name: `Route ${routesRef.current.length + 1}`, segmentIds: [], startNode: null, endNode: null, waypoints: [], restrictions: { ...restrictionsRef.current } }
    setError(null)
    update([...routesRef.current, route], route.id, 'create')
  }, [update])
  const deleteRoute = useCallback((id: string) => {
    if (!loaded.current || !routesRef.current.some(route => route.id === id)) return
    setBlockedRequest(null)
    const next = removePlannedRoute(routesRef.current, activeRef.current, id)
    setError(null)
    update(next.routes, next.activeId, 'delete')
    if (next.activeId) applyTripRestrictions(next.routes.find(route => route.id === next.activeId))
  }, [update, applyTripRestrictions])
  const rename = useCallback((id: string, name: string) => {
    const route = routesRef.current.find(item => item.id === id)
    if (!route || route.name === name) return
    update(routesRef.current.map(item => item.id === id ? { ...item, name } : item), activeRef.current, `rename:${id}`)
  }, [update])
  const setRouteColor = useCallback((id: string, color: string) => {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return
    update(routesRef.current.map(route => route.id === id ? { ...route, color } : route), activeRef.current, `color:${id}`)
  }, [update])
  const setRouteVisibility = useCallback((id: string, visible: boolean) => {
    update(routesRef.current.map(route => route.id === id ? { ...route, visible } : route), activeRef.current, 'visibility')
  }, [update])
  const finishRename = useCallback(() => { history.current.finishAction() }, [])
  const undo = useCallback(() => {
    setBlockedRequest(null)
    const snapshot = history.current.undo()
    setCanUndo(history.current.canUndo)
    if (!snapshot) return
    setError(null)
    update(snapshot.routes, snapshot.activeId)
    if (snapshot.activeId) applyTripRestrictions(snapshot.routes.find(route => route.id === snapshot.activeId))
  }, [update, applyTripRestrictions])
  const editWaypoint = useCallback((edit: WaypointEdit, previewOnly = false): boolean => {
    if (!graph.current || !loaded.current) return false
    const selected = graph.current.segments.get(edit.segmentId)
    if (!selected) return false
    const reason = blockedCountryReason(selected, restrictionsRef.current, graph.current.countryStatuses)
    if (reason) {
      if (!previewOnly) setBlockedRequest({ reason, edit, routeId: activeRef.current })
      return false
    }
    let route = routesRef.current.find(item => item.id === activeRef.current)
    if (!route) route = { id: newId(), name: `Route ${routesRef.current.length + 1}`, segmentIds: [], startNode: null, endNode: null, waypoints: [], restrictions: { ...restrictionsRef.current } }
    if (!routeIsConnected(route, graph.current)) { setError('This saved route does not match the current segment graph.'); return false }
    const edited = editRouteWaypoint(route, edit, graph.current, restrictionsRef.current)
    if (!edited) { if (!previewOnly) setError(strings.noConnection); return false }
    setError(null)
    if (previewOnly) { setPreview(edited); return true }
    const endpointIds = [edited.segmentIds[0], edited.segmentIds[edited.segmentIds.length - 1]]
    if (endpointIds.some(id => id && !graph.current!.geometries?.has(id))) pendingEndpointOptimization.current = route.id
    const exists = routesRef.current.some(item => item.id === route!.id)
    update(exists ? routesRef.current.map(item => item.id === route!.id ? edited : item) : [...routesRef.current, edited], route.id, 'waypoints')
    return true
  }, [update, strings])
  const cancelPreview = useCallback(() => setPreview(null), [])
  const removeWaypoint = useCallback((id: string) => {
    const route = routesRef.current.find(item => item.id === activeRef.current)
    if (!route || !graph.current) return
    const edited = removeRouteWaypoint(route, id, graph.current, restrictionsRef.current)
    if (!edited) { setError('No connection between the remaining waypoints was found.'); return }
    setError(null)
    update(routesRef.current.map(item => item.id === route.id ? edited : item), route.id, 'waypoint-delete')
  }, [update])
  const removeEndSegment = useCallback((end: 'start' | 'end') => {
    const route = routesRef.current.find(item => item.id === activeRef.current)
    if (!route || !graph.current) return
    const edited = trimRouteSegment(route, end, graph.current)
    if (!edited) { setError('The routing graph needs segment endpoint coordinates to trim this route.'); return }
    setError(null)
    update(routesRef.current.map(item => item.id === route.id ? edited : item), route.id, 'segment-delete')
  }, [update])
  const changeRestrictions = useCallback((next: RoutingRestrictions, replan = true) => {
    restrictionsRef.current = next
    setRestrictions(next)
    setPreview(null)
    setBlockedRequest(null)
    setError(null)
    const route = routesRef.current.find(item => item.id === activeRef.current)
    if (!route) return
    // The flags belong to the active trip: store them there and re-route with them.
    const planned = replan && graph.current ? replanWithRestrictions(route, graph.current, next) : null
    update(routesRef.current.map(item => item.id === route.id ? { ...(planned ?? route), restrictions: { ...next } } : item), route.id, 'restrictions')
  }, [update])
  /** Create a trip from a shared link. It is calculated once the route graph and geometry are loaded. */
  const importTrip = useCallback((trip: TripShareParams) => { setPendingImport(trip) }, [])
  useEffect(() => {
    const trip = pendingImport, indexed = graph.current, store = geometryStore.current
    if (!trip || !ready || !loaded.current || !indexed || !store || importInProgress.current) return
    importInProgress.current = true
    ;(async () => {
      const geometries = await loadAllGeometries(Array.from(indexed.segments.values()), segment => store.get(segment))
      const route = buildSharedTrip(trip, indexed, geometries, newId(), `Route ${routesRef.current.length + 1}`)
      if (!route) { setError(importFailedLabel.current); return }
      setError(null)
      update([...routesRef.current, route], route.id, 'import')
      applyTripRestrictions(route)
      pendingEndpointOptimization.current = route.id
    })().catch(err => {
      console.error('Could not calculate the shared trip:', err)
      setError(importFailedLabel.current)
    }).finally(() => {
      importInProgress.current = false
      setPendingImport(null)
    })
  }, [pendingImport, ready, applyTripRestrictions, update])
  const confirmBlockedCountry = useCallback(() => {
    if (!blockedRequest || blockedRequest.routeId !== activeRef.current) { setBlockedRequest(null); return }
    const next = { ...restrictionsRef.current,
      ...(blockedRequest.reason === 'restricted' ? { avoidRestricted: false } : { avoidUnsafe: false }) }
    changeRestrictions(next, false)
    editWaypoint(blockedRequest.edit)
  }, [blockedRequest, changeRestrictions, editWaypoint])
  const dismissBlockedCountry = useCallback(() => setBlockedRequest(null), [])
  useEffect(() => { if (!enabled) { setBlockedRequest(null); setPreview(null) } }, [enabled])
  useEffect(() => {
    if (!ready || !graph.current) return
    const route = routesRef.current.find(item => item.id === activeRef.current)
    if (!route || routeAllowed(route, graph.current, restrictionsRef.current)) return
    const planned = replanWithRestrictions(route, graph.current, restrictionsRef.current)
    if (planned) {
      const next = routesRef.current.map(item => item.id === route.id ? planned : item)
      routesRef.current = next
      setRoutes(next)
      try { writePlannedRoutes(localStorage, next); setSaved(true) }
      catch (err) { console.warn('Could not persist restriction replan:', err) }
    }
  }, [activeId, ready])
  const activeRoute = preview || routes.find(route => route.id === activeId) || null
  const policyConflict = !!(graph.current && activeRoute && !routeAllowed(activeRoute, graph.current, restrictions))
  const displayedRoutes = preview ? routes.map(route => route.id === preview.id ? preview : route) : routes
  const geometry = usePlanRouteGeometry(enabled, ready, activeRoute, graph.current, geometryStore.current)
  const failedGeometryKeys = useRef(new Set<string>())
  useEffect(() => {
    const indexed = graph.current, store = geometryStore.current, version = geometryVersion.current
    if ((!enabled && !needsSavedGeometry) || !ready || !indexed || !store || !version || preview) return
    let active = true
    const pending = routes.find(route => route.segmentIds.length && route.waypoints?.length &&
      route.displayGeometryKey !== displayGeometryKey(route, version) &&
      !failedGeometryKeys.current.has(`${route.id}:${displayGeometryKey(route, version)}`))
    if (!pending) return
    const expected = displayGeometryKey(pending, version)
    const pendingKey = `${pending.id}:${expected}`
    ;(async () => {
      const geometries = new Map<string, import('../lib/route-geometry').SegmentGeometry>()
      for (const id of Array.from(new Set(pending.segmentIds))) {
        const segment = indexed.segments.get(id)
        if (!segment) throw new Error(`Missing segment ${id}`)
        geometries.set(id, await store.get(segment))
        if (!active) return
      }
      const displayGeometry = fullRouteGeometry(pending, indexed, geometries)
      if (!active) return
      const current = routesRef.current.find(route => route.id === pending.id)
      if (!current || displayGeometryKey(current, version) !== expected) return
      const next = routesRef.current.map(route => route.id === current.id ? { ...route, displayGeometry, displayGeometryKey: expected } : route)
      routesRef.current = next; setRoutes(next)
      try { writePlannedRoutes(localStorage, next); setSaved(true) }
      catch (error) { console.warn('Could not cache route display geometry in storage:', error) }
    })().catch(error => {
      failedGeometryKeys.current.add(pendingKey)
      if (active) { console.error('Could not load saved route geometry:', error); setError('Could not load the complete route geometry.') }
    })
    return () => { active = false }
  }, [enabled, needsSavedGeometry, ready, routes, preview])
  const distanceMetres = activeRoute ? geometry.trimmed?.distance_m ?? null : null
  useEffect(() => {
    if (!geometry.trimmed || !activeRoute || preview || !graph.current || pendingEndpointOptimization.current !== activeRoute.id) return
    pendingEndpointOptimization.current = null
    const replanned = replanRouteEndpoints(activeRoute, graph.current, restrictionsRef.current)
    if (!replanned) return
    const signature = (route: PlannedRoute) => JSON.stringify([route.segmentIds, route.startNode, route.endNode,
      route.waypoints?.map(point => [point.segmentIndex, point.direction])])
    if (signature(replanned) !== signature(activeRoute)) {
      const next = routesRef.current.map(route => route.id === activeRoute.id ? replanned : route)
      routesRef.current = next
      setRoutes(next)
      try { writePlannedRoutes(localStorage, next); setSaved(true) }
      catch (err) { console.warn('Could not persist endpoint optimization:', err) }
    }
  }, [activeRoute, preview, geometry.revision, geometry.trimmed?.distance_m])
  useEffect(() => {
    if (!geometry.trimmed || !activeRoute || preview || !loaded.current) return
    const current = routesRef.current.find(route => route.id === activeRoute.id)
    if (current !== activeRoute || current.distance_m === geometry.trimmed.distance_m) return
    const next = routesRef.current.map(route => route.id === current.id ? { ...route, distance_m: geometry.trimmed!.distance_m } : route)
    routesRef.current = next
    setRoutes(next)
    try { writePlannedRoutes(localStorage, next); setSaved(true) }
    catch (error) { console.error('Could not save route distance:', error); setSaved(false) }
  }, [activeRoute, preview, geometry.trimmed?.distance_m])
  const segmentInfo = (id: string) => graph.current?.segments.get(id)
  const segmentBounds = useCallback(async (id: string): Promise<[[number, number], [number, number]]> => {
    const segment = graph.current?.segments.get(id)
    if (!segment) throw new Error(`Ferry segment ${id} is unavailable`)
    const coordinates = geometryStore.current ? (await geometryStore.current.get(segment)).coordinates
      : [segment.start_coordinate, segment.end_coordinate].filter((coordinate): coordinate is [number, number] => coordinate !== undefined)
    const bounds = calculateItineraryBounds({ type: 'LineString', coordinates })
    if (!bounds) throw new Error(`Ferry segment ${id} has no geometry`)
    return bounds
  }, [])
  const borderPostForNode = (id: string) => graph.current?.borderPostNodes?.get(id) || id
  return { routes: displayedRoutes, activeId, activeRoute, distanceMetres, canUndo, segmentInfo, segmentBounds, borderPostForNode,
    restrictions, changeRestrictions, blockedRequest, confirmBlockedCountry, dismissBlockedCountry, policyConflict, importTrip,
    trimmedRoute: geometry.trimmed, geometryLoading: geometry.loading, geometryError: geometry.error,
    ready, error, saved, selectRoute, newRoute, deleteRoute, rename, setRouteColor, setRouteVisibility, finishRename, undo,
    editWaypoint, cancelPreview, removeWaypoint, removeEndSegment }
}
