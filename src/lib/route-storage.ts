import type { PlannedRoute } from './route-planner'

export const PLANNED_ROUTES_KEY = 'overland-planned-routes-v1'

function validDisplayGeometry(value: any): boolean {
  const point = (p: any) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90
  return value && value.type === 'FeatureCollection' && Array.isArray(value.features) && value.features.every((f: any) =>
    f?.type === 'Feature' && (f.geometry?.type === 'Point' ? point(f.geometry.coordinates) :
      f.geometry?.type === 'LineString' && Array.isArray(f.geometry.coordinates) && f.geometry.coordinates.length >= 2 && f.geometry.coordinates.every(point)))
}

function validRestrictions(value: any): boolean {
  return !!value && typeof value === 'object' && typeof value.avoidUnsafe === 'boolean' && typeof value.avoidRestricted === 'boolean' &&
    (value.excludeClosedBorders === undefined || typeof value.excludeClosedBorders === 'boolean')
}

export function readPlannedRoutes(storage: Pick<Storage, 'getItem'>): PlannedRoute[] {
  const stored = storage.getItem(PLANNED_ROUTES_KEY)
  if (!stored) return []
  const parsed: unknown = JSON.parse(stored)
  if (!Array.isArray(parsed) || !parsed.every(route => route && typeof route.id === 'string' &&
    typeof route.name === 'string' && Array.isArray(route.segmentIds) && route.segmentIds.every((id: unknown) => typeof id === 'string') &&
    (route.startNode === null || typeof route.startNode === 'string') && (route.endNode === null || typeof route.endNode === 'string') &&
    (route.distance_m === undefined || (typeof route.distance_m === 'number' && Number.isFinite(route.distance_m) && route.distance_m >= 0)) &&
    (route.color === undefined || (typeof route.color === 'string' && /^#[0-9a-f]{6}$/i.test(route.color))) &&
    (route.visible === undefined || typeof route.visible === 'boolean') &&
    (route.restrictions === undefined || validRestrictions(route.restrictions)) &&
    (route.displayGeometry === undefined || validDisplayGeometry(route.displayGeometry)) &&
    (route.displayGeometryKey === undefined || typeof route.displayGeometryKey === 'string') &&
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
  const serialize = (items: PlannedRoute[]) => JSON.stringify(items)
  try {
    storage.setItem(PLANNED_ROUTES_KEY, serialize(routes))
  } catch (error) {
    // Full displayGeometry is a cache that can be rebuilt from the route graph;
    // strip it one route at a time (or all if still needed) if localStorage quota is exceeded.
    if (!routes.some(route => route.displayGeometry !== undefined)) throw error
    const stripped = routes.map(({ displayGeometry: _geometry, displayGeometryKey: _key, ...rest }) => rest)
    storage.setItem(PLANNED_ROUTES_KEY, serialize(stripped))
  }
}

/** Keep another route selected when the active one is removed. */
export function removePlannedRoute(routes: PlannedRoute[], activeId: string | null, id: string): { routes: PlannedRoute[]; activeId: string | null } {
  const remaining = routes.filter(route => route.id !== id)
  return { routes: remaining, activeId: activeId === id ? remaining[0]?.id ?? null : activeId }
}
