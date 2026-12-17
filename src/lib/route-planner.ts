/** A compact, undirected routing graph; source tracks do not define one-way rules. */
import type { RoutingRestrictions } from './routing-restrictions'
export type RouteCoordinate = [number, number]
export type TravelDirection = 'forward' | 'reverse'
export interface PlanWaypoint { id: string; coordinate: RouteCoordinate; segmentId: string; segmentIndex: number; direction?: TravelDirection }
/** Hand-maintained segment attributes (Firestore `segment` collection). A missing field means "no information". */
export interface SegmentAttributes {
  /** Duration of the segment in hours and in days. */
  duration_hours?: number
  duration_days?: number
  /** Land only: true = an escort is needed; false or missing = normal. */
  escort?: boolean
  /** Land only: true = a permit is needed; false or missing = free. */
  permit?: boolean
  /** Land only: 0 or missing = unknown, 1 very slow (0-15 km/h), 2 slow (15-60), 3 normal (60-100), 4 fast (100-130). */
  road_speed?: 0 | 1 | 2 | 3 | 4
  /** Land only: unpaved road; missing = false. */
  unpaved?: boolean
  /** Shipping only: how the vehicle is shipped; missing = other. */
  shipping_transport?: 'roro' | 'container' | 'flight' | 'truck' | 'train'
  /** Ferry and shipping: free-text note shown in the viewer. */
  comment?: string
  /** Ferry only: true = the driver must travel separately; false/null = the driver travels with the vehicle. */
  driver_excluded?: boolean
  /** Ferry and shipping only: true = only bikes are carried; false or missing = any vehicle. */
  bike_only?: boolean
  /** Ferry only: true = only passengers and bicycles are carried; false or missing = vehicles too. */
  passenger_only?: boolean
  /** Status of the segment (int64 from Firestore, imported unchanged); missing = no information. */
  is_open?: number
}
export interface PlannerSegment extends SegmentAttributes { id: string; start_node: string; end_node: string; length_m: number; legacy_id?: string; name?: string; start_coordinate?: RouteCoordinate; end_coordinate?: RouteCoordinate; mode?: 'land' | 'ferry' | 'shipping'; countries?: string[]; overlanding?: number; geometry_offset?: number; geometry_length?: number }
export interface PlannerGraph { segments: PlannerSegment[]; archive_sha256?: string; geometry_sha256?: string; border_post_nodes?: Record<string, string> }
export interface PlannedRoute { id: string; name: string; segmentIds: string[]; startNode: string | null; endNode: string | null; distance_m?: number; waypoints?: PlanWaypoint[]; color?: string; visible?: boolean; /** Routing restrictions the trip was planned with; undefined on trips saved before this field existed. */ restrictions?: RoutingRestrictions; displayGeometry?: GeoJSON.FeatureCollection<GeoJSON.LineString | GeoJSON.Point>; displayGeometryKey?: string }
interface GraphStep { segmentId: string; to: string; length_m: number }
export interface IndexedGraph { segments: Map<string, PlannerSegment>; adjacency: Map<string, GraphStep[]>; borderPostNodes?: ReadonlyMap<string, string>; closedBorderNodes?: ReadonlySet<string>; countryStatuses?: ReadonlyMap<string, number>; geometries?: Map<string, import('./route-geometry').SegmentGeometry> }

/** Routing preference only; physical distances remain in length_m. */
export function segmentRoutingCost(segment: PlannerSegment): number {
  return segment.length_m * (segment.mode === 'shipping' ? 3 : segment.mode === 'ferry' ? 2 : 1)
}

export function indexPlannerGraph(graph: PlannerGraph): IndexedGraph {
  if (!graph || !Array.isArray(graph.segments)) throw new Error('Invalid route graph')
  const segments = new Map<string, PlannerSegment>()
  const adjacency = new Map<string, GraphStep[]>()
  const connect = (from: string, step: GraphStep) => {
    const neighbours = adjacency.get(from) || []
    neighbours.push(step)
    adjacency.set(from, neighbours)
  }
  for (const edge of graph.segments) {
    if (!edge || typeof edge.id !== 'string' || !edge.id || segments.has(edge.id) ||
        typeof edge.start_node !== 'string' || !edge.start_node || typeof edge.end_node !== 'string' || !edge.end_node ||
        typeof edge.length_m !== 'number' || !Number.isFinite(edge.length_m) || edge.length_m < 0) throw new Error('Invalid route graph segment')
    segments.set(edge.id, edge)
    connect(edge.start_node, { segmentId: edge.id, to: edge.end_node, length_m: edge.length_m })
    connect(edge.end_node, { segmentId: edge.id, to: edge.start_node, length_m: edge.length_m })
  }
  const borderPostNodes = new Map<string, string>()
  if (graph.border_post_nodes !== undefined) {
    if (!graph.border_post_nodes || typeof graph.border_post_nodes !== 'object' || Array.isArray(graph.border_post_nodes)) throw new Error('Invalid border-post node mapping')
    for (const [node, post] of Object.entries(graph.border_post_nodes)) {
      if (!node || typeof post !== 'string' || !post) throw new Error('Invalid border-post node mapping')
      borderPostNodes.set(node, post)
    }
  }
  return { segments, adjacency, borderPostNodes }
}

export function routeIsConnected(route: PlannedRoute, graph: IndexedGraph): boolean {
  if (!route.segmentIds.length) return route.startNode === null && route.endNode === null
  if (!route.startNode || !route.endNode) return false
  let node = route.startNode
  for (const id of route.segmentIds) {
    const edge = graph.segments.get(id)
    if (!edge) return false
    if (edge.start_node === node) node = edge.end_node
    else if (edge.end_node === node) node = edge.start_node
    else return false
  }
  return node === route.endNode
}

/** Nodes at each segment boundary in the route's actual travel direction. */
export function routeVertices(route: PlannedRoute, graph: IndexedGraph): string[] | null {
  if (!routeIsConnected(route, graph)) return null
  if (!route.startNode) return []
  const nodes = [route.startNode]
  for (const id of route.segmentIds) {
    const edge = graph.segments.get(id)!
    nodes.push(edge.start_node === nodes[nodes.length - 1] ? edge.end_node : edge.start_node)
  }
  return nodes
}

/** Translate old geometry-based IDs only when the whole saved route remains connected. */
export function migratePlannedRoutes(routes: PlannedRoute[], graph: IndexedGraph): PlannedRoute[] {
  const legacy = new Map<string, string>()
  graph.segments.forEach(segment => {
    if (segment.legacy_id) legacy.set(segment.legacy_id, segment.id)
  })
  return routes.map(route => {
    const ids = route.segmentIds.map(id => graph.segments.has(id) ? id : legacy.get(id) ?? id)
    if (ids.every((id, index) => id === route.segmentIds[index])) return route
    const migrated = { ...route, segmentIds: ids, ...(route.waypoints ? { waypoints: route.waypoints.map(point => ({ ...point, segmentId: legacy.get(point.segmentId) ?? point.segmentId })) } : {}) }
    return routeIsConnected(migrated, graph) ? migrated : route
  })
}

/** Find the shortest connection to either end of the selected segment. */
function shortestConnection(graph: IndexedGraph, start: string, target: PlannerSegment): { ids: string[]; cost: number; endNode: string } | null {
  const distance = new Map<string, number>([[start, 0]])
  const previous = new Map<string, { from: string; segmentId: string }>()
  const queue: Array<{ node: string; cost: number }> = [{ node: start, cost: 0 }]
  while (queue.length) {
    queue.sort((a, b) => a.cost - b.cost)
    const current = queue.shift()!
    if (current.cost !== distance.get(current.node)) continue
    if (current.node === target.start_node || current.node === target.end_node) {
      const ids: string[] = []
      let node = current.node
      while (node !== start) {
        const step = previous.get(node)!
        ids.push(step.segmentId)
        node = step.from
      }
      return { ids: ids.reverse(), cost: current.cost,
        endNode: current.node === target.start_node ? target.end_node : target.start_node }
    }
    for (const step of graph.adjacency.get(current.node) || []) {
      // The selected segment is traversed once after reaching its nearest end.
      if (step.segmentId === target.id) continue
      const cost = current.cost + segmentRoutingCost(graph.segments.get(step.segmentId)!)
      if (cost < (distance.get(step.to) ?? Infinity)) {
        distance.set(step.to, cost)
        previous.set(step.to, { from: current.node, segmentId: step.segmentId })
        queue.push({ node: step.to, cost })
      }
    }
  }
  return null
}

/** Apply a click, adding a shortest connection when the target is not adjacent. */
export function extendPlannedRoute(route: PlannedRoute, segmentId: string, graph: IndexedGraph): PlannedRoute | null {
  const selected = graph.segments.get(segmentId)
  if (!selected || !routeIsConnected(route, graph)) return null
  const count = route.segmentIds.length
  if (!count) return { ...route, segmentIds: [segmentId], startNode: selected.start_node, endNode: selected.end_node }
  if (route.segmentIds[count - 1] === segmentId) {
    if (count === 1) return { ...route, segmentIds: [], startNode: null, endNode: null }
    const previousEnd = selected.start_node === route.endNode ? selected.end_node : selected.start_node
    return { ...route, segmentIds: route.segmentIds.slice(0, -1), endNode: previousEnd }
  }
  if (route.segmentIds[0] === segmentId) {
    const nextStart = selected.start_node === route.startNode ? selected.end_node : selected.start_node
    return { ...route, segmentIds: route.segmentIds.slice(1), startNode: nextStart }
  }
  if (count === 1) {
    const first = graph.segments.get(route.segmentIds[0])!
    // The first segment's orientation is provisional until a second segment
    // establishes which end is shared. The second click follows the first.
    for (const shared of [first.start_node, first.end_node]) {
      if (selected.start_node === shared || selected.end_node === shared) {
        const startNode = shared === first.start_node ? first.end_node : first.start_node
        const endNode = shared === selected.start_node ? selected.end_node : selected.start_node
        return { ...route, startNode, endNode, segmentIds: [...route.segmentIds, segmentId] }
      }
    }
    // Neither end touches directly; resolve the provisional first direction
    // by choosing the shorter connection from its two ends.
    const forward = shortestConnection(graph, first.end_node, selected)
    const reverse = shortestConnection(graph, first.start_node, selected)
    if (!forward && !reverse) return null
    const useForward = !!forward && (!reverse || forward.cost <= reverse.cost)
    const connection = (useForward ? forward : reverse)!
    return { ...route, startNode: useForward ? first.start_node : first.end_node,
      endNode: connection.endNode, segmentIds: [...route.segmentIds, ...connection.ids, segmentId] }
  }
  if (selected.start_node === route.endNode || selected.end_node === route.endNode) {
    return { ...route, endNode: selected.start_node === route.endNode ? selected.end_node : selected.start_node,
      segmentIds: [...route.segmentIds, segmentId] }
  }
  if (selected.start_node === route.startNode || selected.end_node === route.startNode) {
    return { ...route, startNode: selected.start_node === route.startNode ? selected.end_node : selected.start_node,
      segmentIds: [segmentId, ...route.segmentIds] }
  }
  const connection = shortestConnection(graph, route.endNode!, selected)
  if (!connection) return null
  return { ...route, endNode: connection.endNode,
    segmentIds: [...route.segmentIds, ...connection.ids, segmentId] }
}

/** Sum each traversal, including repeated segments in previously saved routes. */
export function routeDistanceMetres(route: PlannedRoute, graph: IndexedGraph): number | null {
  let distance = 0
  for (const id of route.segmentIds) {
    const segment = graph.segments.get(id)
    if (!segment) return null
    distance += segment.length_m
  }
  return distance
}

/** Refresh stored totals from the active graph; unknown segments have no total. */
export function updateRouteDistances(routes: PlannedRoute[], graph: IndexedGraph | null): PlannedRoute[] {
  return routes.map(route => {
    if (!graph && route.segmentIds.length) return route
    const distance = graph ? routeDistanceMetres(route, graph) : 0
    if (distance === null) {
      const { distance_m: _oldDistance, ...withoutDistance } = route
      return withoutDistance
    }
    return route.distance_m === distance ? route : { ...route, distance_m: distance }
  })
}
