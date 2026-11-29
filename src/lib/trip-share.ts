import { buildWaypointRoute } from './waypoint-routing'
import { nearestSegment } from './route-recovery'
import { routeIsConnected, type IndexedGraph, type PlannedRoute, type PlanWaypoint, type RouteCoordinate } from './route-planner'
import type { SegmentGeometry } from './route-geometry'
import { DEFAULT_ROUTING_RESTRICTIONS, type RoutingRestrictions } from './routing-restrictions'

/** Base of every shared trip link. Trips are shared as query parameters so the static site can serve one page. */
export const TRIP_SHARE_URL = 'https://www.overlandmap.ch/route/'
export const TRIP_JSON_TYPE = 'overland-map-trip'
export const TRIP_JSON_VERSION = 1
export const MAX_SHARED_WAYPOINTS = 200
export const MAX_SHARED_NAME_LENGTH = 120

/** The inputs that define a trip. The segments are not shared: they are recalculated on the receiving device. */
export interface TripShareParams {
  name?: string
  waypoints: RouteCoordinate[]
  restrictions: RoutingRestrictions
}

/** Portable trip intent exchanged as JSON. Graph-derived segment and geometry data is deliberately excluded. */
export interface SharedTripJson {
  type: typeof TRIP_JSON_TYPE
  version: typeof TRIP_JSON_VERSION
  name?: string
  waypoints: Array<{ longitude: number; latitude: number }>
  routing: {
    avoidUnsafe: boolean
    avoidRestricted: boolean
    excludeClosedBorders: boolean
  }
}

export function sharedTripJson(trip: TripShareParams): SharedTripJson {
  return {
    type: TRIP_JSON_TYPE,
    version: TRIP_JSON_VERSION,
    ...(trip.name?.trim() ? { name: trip.name.trim() } : {}),
    waypoints: trip.waypoints.map(([longitude, latitude]) => ({ longitude, latitude })),
    routing: {
      avoidUnsafe: trip.restrictions.avoidUnsafe,
      avoidRestricted: trip.restrictions.avoidRestricted,
      excludeClosedBorders: trip.restrictions.excludeClosedBorders !== false
    }
  }
}

export function serializeTripJson(trip: TripShareParams): string {
  return JSON.stringify(sharedTripJson(trip))
}

function validCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Parse a portable trip JSON string or object. The receiver must recalculate its route on its current graph. */
export function parseTripJson(input: unknown): TripShareParams | 'invalid' {
  let value: unknown = input
  if (typeof input === 'string') {
    try { value = JSON.parse(input) } catch { return 'invalid' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'invalid'
  const document = value as Record<string, unknown>
  if (document.type !== TRIP_JSON_TYPE || document.version !== TRIP_JSON_VERSION ||
      !Array.isArray(document.waypoints) || document.waypoints.length === 0 ||
      document.waypoints.length > MAX_SHARED_WAYPOINTS ||
      !document.routing || typeof document.routing !== 'object' || Array.isArray(document.routing)) return 'invalid'
  if (Object.keys(document).some(key => !['type', 'version', 'name', 'waypoints', 'routing'].includes(key))) return 'invalid'
  const name = document.name === undefined ? undefined : typeof document.name === 'string' ? document.name.trim() : null
  if (name === null || (name !== undefined && name.length > MAX_SHARED_NAME_LENGTH)) return 'invalid'
  const routing = document.routing as Record<string, unknown>
  if (Object.keys(routing).some(key => !['avoidUnsafe', 'avoidRestricted', 'excludeClosedBorders'].includes(key))) return 'invalid'
  if (typeof routing.avoidUnsafe !== 'boolean' || typeof routing.avoidRestricted !== 'boolean' ||
      typeof routing.excludeClosedBorders !== 'boolean') return 'invalid'
  const waypoints: RouteCoordinate[] = []
  for (const point of document.waypoints) {
    if (!point || typeof point !== 'object' || Array.isArray(point)) return 'invalid'
    const coordinate = point as Record<string, unknown>
    if (Object.keys(coordinate).some(key => !['longitude', 'latitude'].includes(key))) return 'invalid'
    if (!validCoordinate(coordinate.longitude) || !validCoordinate(coordinate.latitude) ||
        Math.abs(coordinate.longitude) > 180 || Math.abs(coordinate.latitude) > 90) return 'invalid'
    waypoints.push([coordinate.longitude, coordinate.latitude])
  }
  return {
    ...(name ? { name } : {}),
    waypoints,
    restrictions: {
      avoidUnsafe: routing.avoidUnsafe,
      avoidRestricted: routing.avoidRestricted,
      excludeClosedBorders: routing.excludeClosedBorders
    }
  }
}

/** Parameters of a trip, or null when it has no waypoints to share. */
export function tripShareParams(route: PlannedRoute): TripShareParams | null {
  const waypoints = route.waypoints?.map(point => point.coordinate) ?? []
  if (!waypoints.length) return null
  return {
    name: route.name.trim() || undefined,
    waypoints,
    restrictions: { ...DEFAULT_ROUTING_RESTRICTIONS, ...route.restrictions }
  }
}

const roundCoordinate = (value: number) => String(Math.round(value * 1e5) / 1e5)
const flag = (value: boolean) => value ? '1' : '0'

export function tripShareUrl(trip: TripShareParams): string {
  const parts: string[] = []
  if (trip.name) parts.push(`name=${encodeURIComponent(trip.name)}`)
  parts.push(`waypoints=${trip.waypoints.map(([lng, lat]) => `${roundCoordinate(lng)},${roundCoordinate(lat)}`).join(';')}`)
  parts.push(`avoid_unsafe=${flag(trip.restrictions.avoidUnsafe)}`)
  parts.push(`avoid_restricted=${flag(trip.restrictions.avoidRestricted)}`)
  parts.push(`exclude_closed=${flag(trip.restrictions.excludeClosedBorders !== false)}`)
  return `${TRIP_SHARE_URL}?${parts.join('&')}`
}

const NUMBER = /^-?\d+(\.\d+)?$/

function parseFlag(value: string | null, fallback: boolean): boolean | null {
  if (value === null) return fallback
  if (value === '1') return true
  if (value === '0') return false
  return null
}

/**
 * Read trip parameters from a URL query string.
 * Returns null when the query has no trip (no waypoints parameter), the parameters
 * when they are valid, and 'invalid' when a trip is present but malformed.
 */
export function parseTripShare(search: string): TripShareParams | 'invalid' | null {
  const query = new URLSearchParams(search)
  const raw = query.get('waypoints')
  if (raw === null) return null
  const waypoints: RouteCoordinate[] = []
  for (const pair of raw.split(';')) {
    const [lngText, latText, extra] = pair.split(',')
    if (extra !== undefined || lngText === undefined || latText === undefined || !NUMBER.test(lngText) || !NUMBER.test(latText)) return 'invalid'
    const lng = Number(lngText), lat = Number(latText)
    if (Math.abs(lng) > 180 || Math.abs(lat) > 90) return 'invalid'
    waypoints.push([lng, lat])
  }
  if (waypoints.length === 0 || waypoints.length > MAX_SHARED_WAYPOINTS) return 'invalid'
  const name = (query.get('name') ?? '').trim()
  if (name.length > MAX_SHARED_NAME_LENGTH) return 'invalid'
  const avoidUnsafe = parseFlag(query.get('avoid_unsafe'), DEFAULT_ROUTING_RESTRICTIONS.avoidUnsafe)
  const avoidRestricted = parseFlag(query.get('avoid_restricted'), DEFAULT_ROUTING_RESTRICTIONS.avoidRestricted)
  const excludeClosed = parseFlag(query.get('exclude_closed'), DEFAULT_ROUTING_RESTRICTIONS.excludeClosedBorders === true)
  if (avoidUnsafe === null || avoidRestricted === null || excludeClosed === null) return 'invalid'
  return {
    name: name || undefined,
    waypoints,
    restrictions: { avoidUnsafe, avoidRestricted, excludeClosedBorders: excludeClosed }
  }
}

/**
 * Build a trip from shared waypoints: each coordinate is snapped to the nearest segment of
 * the current network and the path is recalculated with the shared restrictions.
 * Returns null when a waypoint is not allowed by the restrictions or cannot be connected.
 */
export function buildSharedTrip(trip: TripShareParams, graph: IndexedGraph, geometries: ReadonlyMap<string, SegmentGeometry>,
  id: string, fallbackName: string): PlannedRoute | null {
  const waypoints: PlanWaypoint[] = []
  trip.waypoints.forEach((coordinate, index) => {
    const match = nearestSegment(graph, geometries, coordinate)
    if (match) waypoints.push({ id: `${id}-waypoint-${index}`, coordinate, segmentId: match.id, segmentIndex: 0 })
  })
  if (waypoints.length !== trip.waypoints.length) return null
  const base: PlannedRoute = { id, name: trip.name || fallbackName, segmentIds: [], startNode: null, endNode: null,
    waypoints: [], restrictions: { ...trip.restrictions } }
  // The builder reads segment geometry from the graph; provide the geometries loaded for this network.
  const previous = graph.geometries
  graph.geometries = new Map(geometries)
  try {
    const route = buildWaypointRoute(base, waypoints, graph, trip.restrictions)
    return route && routeIsConnected(route, graph) ? route : null
  } finally {
    graph.geometries = previous
  }
}
