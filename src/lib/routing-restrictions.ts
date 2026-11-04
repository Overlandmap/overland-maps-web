import type { IndexedGraph, PlannerSegment } from './route-planner'

export interface RoutingRestrictions { avoidUnsafe: boolean; avoidRestricted: boolean }
export type BlockedCountryReason = 'unsafe' | 'forbidden' | 'restricted'
export const DEFAULT_ROUTING_RESTRICTIONS: RoutingRestrictions = { avoidUnsafe: true, avoidRestricted: true }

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
  return !!segment && !blockedCountryReason(segment, restrictions, graph.countryStatuses)
}
