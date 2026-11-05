import { routeIsConnected, routeVertices, segmentRoutingCost, type IndexedGraph, type PlannedRoute, type PlanWaypoint, type PlannerSegment, type RouteCoordinate, type TravelDirection } from './route-planner'
import { DEFAULT_ROUTING_RESTRICTIONS, nodeAllowsTransition, routeAllowed, segmentAllowed, type RoutingRestrictions } from './routing-restrictions'
import { projectOntoSegment, trimRouteGeometry } from './route-geometry'
export { routeVertices } from './route-planner'

export interface WaypointEdit {
  type: 'append' | 'move' | 'insert'
  waypointId: string
  coordinate: RouteCoordinate
  segmentId: string
  /** Occurrence of the route segment where an insertion drag began. */
  segmentIndex?: number
}

const ends = (edge: PlannerSegment, direction: TravelDirection) => direction === 'forward'
  ? { start: edge.start_node, end: edge.end_node } : { start: edge.end_node, end: edge.start_node }

/** Dijkstra with a binary heap, used repeatedly during drag previews. */
function shortestPath(graph: IndexedGraph, start: string, end: string, excluded: string, restrictions: RoutingRestrictions): string[] | null {
  if (!nodeAllowsTransition(graph, start, restrictions) || !nodeAllowsTransition(graph, end, restrictions)) return null
  if (start === end) return []
  const heap: { node: string; cost: number }[] = []
  const push = (item: { node: string; cost: number }) => {
    let i = heap.length
    heap.push(item)
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (heap[parent].cost <= item.cost) break
      heap[i] = heap[parent]; i = parent
    }
    heap[i] = item
  }
  const pop = () => {
    const first = heap[0], last = heap.pop()!
    if (heap.length) {
      let i = 0
      while (2 * i + 1 < heap.length) {
        let child = 2 * i + 1
        if (child + 1 < heap.length && heap[child + 1].cost < heap[child].cost) child++
        if (last.cost <= heap[child].cost) break
        heap[i] = heap[child]; i = child
      }
      heap[i] = last
    }
    return first
  }
  const distances = new Map<string, number>([[start, 0]])
  const previous = new Map<string, { node: string; segment: string }>()
  push({ node: start, cost: 0 })
  while (heap.length) {
    const current = pop()
    if (current.cost !== distances.get(current.node)) continue
    if (current.node === end) {
      const result: string[] = []
      let node = end
      while (node !== start) {
        const step = previous.get(node)!
        result.push(step.segment); node = step.node
      }
      return result.reverse()
    }
    if (!nodeAllowsTransition(graph, current.node, restrictions)) continue
    for (const step of graph.adjacency.get(current.node) || []) {
      if (step.segmentId === excluded || !segmentAllowed(graph, step.segmentId, restrictions)) continue
      const cost = current.cost + segmentRoutingCost(graph.segments.get(step.segmentId)!)
      if (cost < (distances.get(step.to) ?? Infinity)) {
        distances.set(step.to, cost)
        previous.set(step.to, { node: current.node, segment: step.segmentId })
        push({ node: step.to, cost })
      }
    }
  }
  return null
}

function endpointCoordinate(graph: IndexedGraph, id: string, node: string): RouteCoordinate | undefined {
  const edge = graph.segments.get(id)!
  return node === edge.start_node ? edge.start_coordinate : edge.end_coordinate
}

/** Older saved routes retain their exact path; flags mark their two terminal segments. */
export function initializeRouteWaypoints(route: PlannedRoute, graph: IndexedGraph): PlannedRoute {
  if (route.waypoints !== undefined || !route.segmentIds.length) return route
  const vertices = routeVertices(route, graph)
  if (!vertices) return route
  const last = route.segmentIds.length - 1
  const start = endpointCoordinate(graph, route.segmentIds[0], vertices[0])
  const end = endpointCoordinate(graph, route.segmentIds[last], vertices[last + 1])
  if (!start || !end) return route
  const make = (index: number, coordinate: RouteCoordinate): PlanWaypoint => ({
    id: `${route.id}-waypoint-${index}`, coordinate, segmentId: route.segmentIds[index], segmentIndex: index,
    direction: graph.segments.get(route.segmentIds[index])!.start_node === vertices[index] ? 'forward' : 'reverse'
  })
  return { ...route, waypoints: last === 0 ? [make(0, start)] : [make(0, start), make(last, end)] }
}

/** Keep unaffected legs verbatim; recalculate only connections touching edited flags. */
export function buildWaypointRoute(route: PlannedRoute, waypoints: PlanWaypoint[], graph: IndexedGraph, restrictions = DEFAULT_ROUTING_RESTRICTIONS): PlannedRoute | null {
  if (!waypoints.length) return { ...route, waypoints: [], segmentIds: [], startNode: null, endNode: null }
  if (waypoints.some(point => !segmentAllowed(graph, point.segmentId, restrictions))) return null
  type State = { ids: string[]; points: PlanWaypoint[]; start: string; end: string; cost: number }
  const fractions = new Map<string, number>()
  for (const point of waypoints) {
    const geometry = graph.geometries?.get(point.segmentId)
    if (geometry) fractions.set(point.id, geometry.total ? projectOntoSegment(geometry, point.coordinate).along / geometry.total : 0)
  }
  const firstFraction = fractions.get(waypoints[0].id), lastFraction = fractions.get(waypoints[waypoints.length - 1].id)
  const hasEndpoints = firstFraction !== undefined && lastFraction !== undefined
  const options = (point: PlanWaypoint): TravelDirection[] => point.direction ? [point.direction] : ['forward', 'reverse']
  const first = waypoints[0], firstEdge = graph.segments.get(first.segmentId)!
  let states: State[] = options(first).map(direction => {
    const nodes = ends(firstEdge, direction)
    const fraction = hasEndpoints ? (waypoints.length === 1 ? 0 : direction === 'forward' ? 1 - firstFraction : firstFraction) : 1
    return { ids: [first.segmentId], points: [{ ...first, direction, segmentIndex: 0 }], start: nodes.start, end: nodes.end, cost: segmentRoutingCost(firstEdge) * fraction }
  })
  const original = route.waypoints || []
  const oldById = new Map(original.map((point, index) => [point.id, index]))
  for (let i = 1; i < waypoints.length; i++) {
    const point = waypoints[i], edge = graph.segments.get(point.segmentId)!
    const next: State[] = []
    for (const direction of options(point)) {
      let best: State | null = null
      const nodes = ends(edge, direction)
      for (const state of states) {
        const previous = state.points[state.points.length - 1]
        const oldIndex = oldById.get(previous.id)
        const oldA = oldIndex === undefined ? undefined : original[oldIndex]
        const oldB = oldIndex === undefined ? undefined : original[oldIndex + 1]
        const unchanged = oldA && oldB && oldB.id === point.id && oldA.segmentId === previous.segmentId &&
          oldB.segmentId === point.segmentId && oldA.direction === previous.direction && oldB.direction === direction &&
          routeAllowed(route, graph, restrictions, oldA.segmentIndex, oldB.segmentIndex)
        let ids: string[] | null
        if (unchanged) {
          ids = route.segmentIds.slice(oldA.segmentIndex + 1, oldB.segmentIndex + 1)
        } else if (previous.segmentId === point.segmentId && previous.direction === direction) {
          ids = [] // Two flags can refer to the same traversal of one segment.
        } else {
          const connection = shortestPath(graph, state.end, nodes.start, point.segmentId, restrictions)
          ids = connection ? [...connection, point.segmentId] : null
        }
        if (!ids) continue
        const isLast = i === waypoints.length - 1
        let cost = state.cost
        if (!ids.length && previous.segmentId === point.segmentId && previous.direction === direction && hasEndpoints) {
          const before = fractions.get(previous.id), after = fractions.get(point.id)
          if (before !== undefined && after !== undefined && (direction === 'forward' ? after < before : after > before)) continue
          // The current traversal previously ran to the end of this edge;
          // stop at the final flag instead.
          if (isLast) cost -= segmentRoutingCost(edge) * (direction === 'forward' ? 1 - lastFraction : lastFraction)
        }
        cost += ids.reduce((sum, id, index) => {
          const weight = segmentRoutingCost(graph.segments.get(id)!)
          return sum + (hasEndpoints && isLast && index === ids!.length - 1
            ? weight * (direction === 'forward' ? lastFraction : 1 - lastFraction) : weight)
        }, 0)
        const candidate: State = {
          ids: [...state.ids, ...ids], start: state.start, end: nodes.end,
          cost,
          points: [...state.points, { ...point, direction, segmentIndex: state.ids.length + ids.length - 1 }]
        }
        if (!best || candidate.cost < best.cost) best = candidate
      }
      if (best) next.push(best)
    }
    states = next
    if (!states.length) return null
  }
  const best = states.reduce((a, b) => a.cost <= b.cost ? a : b)
  const distance_m = best.ids.reduce((sum, id) => sum + graph.segments.get(id)!.length_m, 0)
  const result = { ...route, segmentIds: best.ids, waypoints: best.points, startNode: best.start, endNode: best.end, distance_m }
  if (hasEndpoints && graph.geometries) result.distance_m = trimRouteGeometry(result, graph, graph.geometries).distance_m
  return routeIsConnected(result, graph) ? result : null
}

export function editRouteWaypoint(original: PlannedRoute, edit: WaypointEdit, graph: IndexedGraph, restrictions = DEFAULT_ROUTING_RESTRICTIONS): PlannedRoute | null {
  const route = initializeRouteWaypoints(original, graph)
  if (route.segmentIds.length && !route.waypoints) return null
  const points = (route.waypoints || []).map(point => ({ ...point }))
  const point: PlanWaypoint = { id: edit.waypointId, coordinate: edit.coordinate, segmentId: edit.segmentId, segmentIndex: 0 }
  if (edit.type === 'move') {
    const index = points.findIndex(item => item.id === edit.waypointId)
    if (index < 0) return null
    points[index] = point
  } else if (edit.type === 'insert') {
    if (edit.segmentIndex === undefined || !route.segmentIds[edit.segmentIndex]) return null
    const index = points.findIndex(item => item.segmentIndex > edit.segmentIndex!)
    if (points.length === 1) points[0].direction = undefined
    points.splice(index < 0 ? points.length : Math.max(1, index), 0, point)
  } else {
    if (points.length === 1) points[0].direction = undefined // Second flag establishes travel direction.
    points.push(point)
  }
  if (route.segmentIds.length === 1 && points.every(item => item.segmentId === route.segmentIds[0])) {
    points.forEach(item => { item.direction = undefined })
  }
  return buildWaypointRoute(route, points, graph, restrictions)
}

export function removeRouteWaypoint(route: PlannedRoute, id: string, graph: IndexedGraph, restrictions = DEFAULT_ROUTING_RESTRICTIONS): PlannedRoute | null {
  if (!route.waypoints?.some(point => point.id === id)) return null
  return buildWaypointRoute(route, route.waypoints.filter(point => point.id !== id), graph, restrictions)
}

/** Filter changes may require a new path and different directions through the anchors. */
export function replanWithRestrictions(route: PlannedRoute, graph: IndexedGraph, restrictions: RoutingRestrictions): PlannedRoute | null {
  const initialized = initializeRouteWaypoints(route, graph)
  if (!initialized.segmentIds.length) return initialized
  if (!initialized.waypoints?.length) return null
  return buildWaypointRoute({ ...initialized, waypoints: [] }, initialized.waypoints.map(point => ({ ...point, direction: undefined })), graph, restrictions)
}

/** Resolve the provisional endpoint directions after their geometry has loaded. */
export function replanRouteEndpoints(route: PlannedRoute, graph: IndexedGraph, restrictions: RoutingRestrictions): PlannedRoute | null {
  if (!route.waypoints?.length) return null
  const last = route.waypoints.length - 1
  return buildWaypointRoute(route, route.waypoints.map((point, index) =>
    index === 0 || index === last ? { ...point, direction: undefined } : point), graph, restrictions)
}

/** Trim exactly one traversal and relocate the terminal flag to the new end. */
export function trimRouteSegment(original: PlannedRoute, end: 'start' | 'end', graph: IndexedGraph): PlannedRoute | null {
  const route = initializeRouteWaypoints(original, graph), vertices = routeVertices(route, graph)
  if (!vertices || !route.segmentIds.length) return null
  if (route.segmentIds.length === 1) return { ...route, waypoints: [], segmentIds: [], startNode: null, endNode: null, distance_m: 0 }
  const start = end === 'start', ids = start ? route.segmentIds.slice(1) : route.segmentIds.slice(0, -1)
  const from = start ? vertices[1] : vertices[0], to = start ? vertices[vertices.length - 1] : vertices[vertices.length - 2]
  const points = (route.waypoints || []).filter(point => start ? point.segmentIndex > 0 : point.segmentIndex < ids.length)
    .map(point => ({ ...point, segmentIndex: point.segmentIndex - (start ? 1 : 0) }))
  const index = start ? 0 : ids.length - 1
  const coordinate = endpointCoordinate(graph, ids[index], start ? from : to)
  if (!coordinate) return null
  const edge = graph.segments.get(ids[index])!
  const direction = edge.start_node === (start ? from : vertices[index]) ? 'forward' : 'reverse'
  const terminal = start ? route.waypoints?.[0] : route.waypoints?.[route.waypoints.length - 1]
  const point: PlanWaypoint = { id: terminal?.id || `${route.id}-trim-${end}-${ids.length}`, coordinate, segmentId: ids[index], segmentIndex: index, direction }
  if (start) points.unshift(point)
  else points.push(point)
  return { ...route, segmentIds: ids, startNode: from, endNode: to, waypoints: points }
}
