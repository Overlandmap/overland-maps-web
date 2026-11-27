import { routeVertices, type IndexedGraph, type PlannerSegment, type PlannedRoute } from './route-planner'

export interface RoutingRestrictions { avoidUnsafe: boolean; avoidRestricted: boolean; excludeClosedBorders?: boolean }
export type BlockedCountryReason = 'unsafe' | 'forbidden' | 'restricted'
export const DEFAULT_ROUTING_RESTRICTIONS: RoutingRestrictions = { avoidUnsafe: true, avoidRestricted: true, excludeClosedBorders: true }

/** Check every associated country: a minimum status alone can hide a second category. */
export function blockedCountryReason(segment: PlannerSegment, restrictions: RoutingRestrictions,
  countryStatuses?: IndexedGraph['countryStatuses']): BlockedCountryReason | null {
  const statuses = (segment.countries || []).map(code => countryStatuses?.get(code.trim().toUpperCase()))
  if (!statuses.length || statuses.some(status => status === undefined)) statuses.push(segment.overlanding)
  if (restrictions.avoidUnsafe && statuses.includes(0)) return 'forbidden'
  if (restrictions.avoidUnsafe && statuses.includes(1)) return 'unsafe'
  if (restrictions.avoidRestricted && statuses.includes(2)) return 'restricted'
  return null
}

export function segmentAllowed(graph: IndexedGraph, id: string, restrictions: RoutingRestrictions): boolean {
  const segment = graph.segments.get(id)
  if (!segment || blockedCountryReason(segment, restrictions, graph.countryStatuses)) return false
  // "Exclude closed and bilateral" covers closed or bilateral segments as well as border posts.
  return !(restrictions.excludeClosedBorders && segmentBlocksRouting(segment))
}

/** Border-post statuses 0 (closed), 1 (bilateral) and 4 (temporary closed) block routing. */
export function borderPostBlocksRouting(status: unknown): boolean {
  if ((typeof status !== 'number' && typeof status !== 'string') || String(status).trim() === '') return false
  return [0, 1, 4].includes(Number(status))
}

/**
 * A segment's own is_open uses the same scale as border posts: 0 closed, 1 bilateral.
 * A missing value means there is no information, so the segment stays usable.
 */
export function segmentBlocksRouting(segment: PlannerSegment): boolean {
  return borderPostBlocksRouting(segment.is_open)
}
/** A closed or bilateral post disconnects incident segments without removing them. */
export function nodeAllowsTransition(graph: IndexedGraph, node: string, restrictions: RoutingRestrictions): boolean {
  return !restrictions.excludeClosedBorders || !graph.closedBorderNodes?.has(node)
}

export function routeAllowed(route: PlannedRoute, graph: IndexedGraph, restrictions: RoutingRestrictions, start = 0, end = route.segmentIds.length - 1): boolean {
  const vertices = routeVertices(route, graph)
  return !!vertices && route.segmentIds.slice(start, end + 1).every(id => segmentAllowed(graph, id, restrictions)) &&
    vertices.slice(start + 1, end + 1).every(node => nodeAllowsTransition(graph, node, restrictions))
}
