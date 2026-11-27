import { routeIsConnected, type IndexedGraph, type PlannedRoute, type PlanWaypoint, type PlannerSegment, type RouteCoordinate } from './route-planner'
import { projectOntoSegment, type SegmentGeometry } from './route-geometry'
import { buildWaypointRoute } from './waypoint-routing'

/**
 * Saved routes reference segment and node IDs of the network they were drawn on.
 * After the network is regenerated those IDs can disappear. A waypoint is the
 * point clicked on the map, which at low zoom can be tens or hundreds of
 * kilometres from the track it selected, so by default it is matched to the
 * nearest segment of the new network wherever that is.
 */
export const RECOVERY_MAX_DISTANCE_M = Infinity

/** Recovered routes keep the user's path even if it crosses currently filtered countries or borders. */
const KEEP_USER_PATH = { avoidUnsafe: false, avoidRestricted: false, excludeClosedBorders: false }

const RAD = Math.PI / 180
function metres(a: RouteCoordinate, b: RouteCoordinate): number {
  const dlat = (b[1] - a[1]) * RAD, dlon = (b[0] - a[0]) * RAD
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dlon / 2) ** 2
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** A route that has segments but is no longer a connected path in the graph. */
export function routeNeedsRecovery(route: PlannedRoute, graph: IndexedGraph): boolean {
  return route.segmentIds.length > 0 && !routeIsConnected(route, graph)
}

/** Waypoint coordinates, or the ends of the stored display geometry for routes without waypoints. */
function anchorPoints(route: PlannedRoute): Array<{ id: string; coordinate: RouteCoordinate }> {
  if (route.waypoints?.length) return route.waypoints.map(point => ({ id: point.id, coordinate: point.coordinate }))
  const features = route.displayGeometry?.features || []
  const first = features[0]?.geometry, last = features[features.length - 1]?.geometry
  const start = first?.type === 'LineString' ? first.coordinates[0] : first?.type === 'Point' ? first.coordinates : null
  const end = last?.type === 'LineString' ? last.coordinates[last.coordinates.length - 1] : last?.type === 'Point' ? last.coordinates : null
  const points = [start, end].filter((point): point is number[] => !!point && point.length >= 2)
  return points.map((point, index) => ({ id: `${route.id}-waypoint-${index}`, coordinate: [point[0], point[1]] as RouteCoordinate }))
}

export function nearestSegment(graph: IndexedGraph, geometries: ReadonlyMap<string, SegmentGeometry>, point: RouteCoordinate): { id: string; distance_m: number } | null {
  let best: { id: string; distance_m: number } | null = null
  geometries.forEach((geometry, id) => {
    if (!graph.segments.has(id)) return
    const projection = projectOntoSegment(geometry, point)
    const distance = metres(point, projection.coordinate)
    if (!best || distance < best.distance_m) best = { id, distance_m: distance }
  })
  return best
}

/**
 * Rebuild a route whose segments no longer exist. Each waypoint is moved onto
 * the nearest segment of the current network and the path between them is
 * recalculated. Returns null if no segment is within maxDistance of a waypoint
 * or the waypoints cannot be connected.
 */
export function recoverRoute(route: PlannedRoute, graph: IndexedGraph, geometries: ReadonlyMap<string, SegmentGeometry>,
  maxDistance = RECOVERY_MAX_DISTANCE_M): PlannedRoute | null {
  const anchors = anchorPoints(route)
  if (!anchors.length) return null
  const waypoints: PlanWaypoint[] = []
  for (const anchor of anchors) {
    const match = nearestSegment(graph, geometries, anchor.coordinate)
    if (!match || match.distance_m > maxDistance) return null
    waypoints.push({ id: anchor.id, coordinate: anchor.coordinate, segmentId: match.id, segmentIndex: 0 })
  }
  // The cached display geometry and total belong to the old path.
  const { displayGeometry: _geometry, displayGeometryKey: _key, distance_m: _distance, ...rest } = route
  const base: PlannedRoute = { ...rest, waypoints: [], segmentIds: [], startNode: null, endNode: null }
  const previous = graph.geometries
  graph.geometries = new Map(geometries)
  try {
    return buildWaypointRoute(base, waypoints, graph, KEEP_USER_PATH)
  } finally {
    graph.geometries = previous
  }
}

export interface RecoveryResult { routes: PlannedRoute[]; recovered: string[]; failed: string[] }

/** Recover every route that no longer matches the graph; other routes are returned untouched. */
export function recoverRoutes(routes: PlannedRoute[], graph: IndexedGraph, geometries: ReadonlyMap<string, SegmentGeometry>): RecoveryResult {
  const recovered: string[] = [], failed: string[] = []
  const next = routes.map(route => {
    if (!routeNeedsRecovery(route, graph)) return route
    const rebuilt = recoverRoute(route, graph, geometries)
    if (rebuilt && routeIsConnected(rebuilt, graph)) { recovered.push(route.id); return rebuilt }
    failed.push(route.id)
    return route
  })
  return { routes: next, recovered, failed }
}

/** Load the geometry of every segment (a few at a time) so waypoints can be matched to the new network. */
export async function loadAllGeometries(segments: Iterable<PlannerSegment>, load: (segment: PlannerSegment) => Promise<SegmentGeometry>,
  concurrency = 8): Promise<Map<string, SegmentGeometry>> {
  const queue = Array.from(segments), result = new Map<string, SegmentGeometry>()
  const worker = async () => {
    for (let segment = queue.pop(); segment; segment = queue.pop()) result.set(segment.id, await load(segment))
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
  return result
}
