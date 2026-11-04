import type { PlannedRoute } from './route-planner'

export const PLANNED_ROUTES_KEY = 'overland-planned-routes-v1'

export function readPlannedRoutes(storage: Pick<Storage, 'getItem'>): PlannedRoute[] {
  const stored = storage.getItem(PLANNED_ROUTES_KEY)
  if (!stored) return []
  const parsed: unknown = JSON.parse(stored)
  if (!Array.isArray(parsed) || !parsed.every(route => route && typeof route.id === 'string' &&
    typeof route.name === 'string' && Array.isArray(route.segmentIds) && route.segmentIds.every((id: unknown) => typeof id === 'string') &&
    (route.startNode === null || typeof route.startNode === 'string') && (route.endNode === null || typeof route.endNode === 'string') &&
    (route.distance_m === undefined || (typeof route.distance_m === 'number' && Number.isFinite(route.distance_m) && route.distance_m >= 0)) &&
    (route.waypoints === undefined || (Array.isArray(route.waypoints) && new Set(route.waypoints.map((point: any) => point?.id)).size === route.waypoints.length &&
      route.waypoints.every((point: any, index: number) => point && typeof point.id === 'string' && point.id &&
        Array.isArray(point.coordinate) && point.coordinate.length === 2 && point.coordinate.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)) &&
        Math.abs(point.coordinate[0]) <= 180 && Math.abs(point.coordinate[1]) <= 90 &&
        Number.isInteger(point.segmentIndex) && point.segmentIndex >= 0 && point.segmentIndex < route.segmentIds.length &&
        (index === 0 || point.segmentIndex >= route.waypoints[index - 1].segmentIndex) &&
        point.segmentId === route.segmentIds[point.segmentIndex] &&
        (point.direction === undefined || point.direction === 'forward' || point.direction === 'reverse')))))) {
    throw new Error('Invalid saved routes')
  }
  return parsed
}

export function writePlannedRoutes(storage: Pick<Storage, 'setItem'>, routes: PlannedRoute[]): void {
  storage.setItem(PLANNED_ROUTES_KEY, JSON.stringify(routes))
}

/** Keep another route selected when the active one is removed. */
export function removePlannedRoute(routes: PlannedRoute[], activeId: string | null, id: string): { routes: PlannedRoute[]; activeId: string | null } {
  const remaining = routes.filter(route => route.id !== id)
  return { routes: remaining, activeId: activeId === id ? remaining[0]?.id ?? null : activeId }
}
