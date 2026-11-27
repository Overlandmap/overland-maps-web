import { indexPlannerGraph, routeIsConnected, type PlannedRoute, type PlannerSegment } from '../route-planner'
import { prepareSegmentGeometry, type SegmentGeometry } from '../route-geometry'
import { loadAllGeometries, recoverRoute, recoverRoutes, routeNeedsRecovery } from '../route-recovery'

// Three land segments in a line along the equator: n1 -a- n2 -b- n3 -c- n4, each about 11 km long.
const lines: Record<string, [number, number][]> = {
  a: [[0, 0], [0.05, 0], [0.1, 0]],
  b: [[0.1, 0], [0.15, 0], [0.2, 0]],
  c: [[0.2, 0], [0.25, 0], [0.3, 0]]
}
const nodes: Record<string, [string, string]> = { a: ['n1', 'n2'], b: ['n2', 'n3'], c: ['n3', 'n4'] }
const segments: PlannerSegment[] = Object.keys(lines).map(id => ({
  id, start_node: nodes[id][0], end_node: nodes[id][1], length_m: 11120, mode: 'land',
  start_coordinate: lines[id][0], end_coordinate: lines[id][2]
}))
const graph = indexPlannerGraph({ segments })
const geometries = new Map<string, SegmentGeometry>(Object.entries(lines).map(([id, coordinates]) => [id, prepareSegmentGeometry(coordinates)]))

/** A route drawn on an earlier network: its IDs no longer exist. */
function staleRoute(overrides: Partial<PlannedRoute> = {}): PlannedRoute {
  return {
    id: 'trip', name: 'My trip', color: '#123456', segmentIds: ['old-1', 'old-2', 'old-3'], startNode: 'old-n1', endNode: 'old-n4',
    waypoints: [
      { id: 'w0', coordinate: [0.02, 0.0001], segmentId: 'old-1', segmentIndex: 0 },
      { id: 'w1', coordinate: [0.28, -0.0001], segmentId: 'old-3', segmentIndex: 2 }
    ],
    displayGeometry: { type: 'FeatureCollection', features: [] }, displayGeometryKey: 'stale', distance_m: 1,
    ...overrides
  }
}

describe('recovering saved routes after the network is regenerated', () => {
  it('detects routes whose segments are gone, and leaves valid routes alone', () => {
    const valid: PlannedRoute = { id: 'ok', name: 'ok', segmentIds: ['a'], startNode: 'n1', endNode: 'n2' }
    expect(routeNeedsRecovery(staleRoute(), graph)).toBe(true)
    expect(routeNeedsRecovery(valid, graph)).toBe(false)
    const result = recoverRoutes([valid], graph, geometries)
    expect(result.routes[0]).toBe(valid)
    expect(result.recovered).toEqual([])
  })

  it('recalculates the path from the waypoints and keeps the route settings', () => {
    const { routes: [route], recovered, failed } = recoverRoutes([staleRoute()], graph, geometries)
    expect(failed).toEqual([])
    expect(recovered).toEqual(['trip'])
    expect(route.segmentIds).toEqual(['a', 'b', 'c'])
    expect(routeIsConnected(route, graph)).toBe(true)
    expect(route.name).toBe('My trip')
    expect(route.color).toBe('#123456')
    expect(route.waypoints?.map(point => point.id)).toEqual(['w0', 'w1'])
    // The old path's cached geometry and distance must not survive.
    expect(route.displayGeometry).toBeUndefined()
    expect(route.displayGeometryKey).toBeUndefined()
    expect(route.distance_m).not.toBe(1)
  })

  it('uses the ends of the stored display geometry when a route has no waypoints', () => {
    const route = staleRoute({
      waypoints: undefined,
      displayGeometry: { type: 'FeatureCollection', features: [
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[0.02, 0], [0.1, 0]] } },
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[0.2, 0], [0.28, 0]] } }
      ] }
    })
    const result = recoverRoutes([route], graph, geometries)
    expect(result.routes[0].segmentIds).toEqual(['a', 'b', 'c'])
  })

  it('matches waypoints clicked far from the track to the nearest current segment', () => {
    // Map clicks at low zoom can be hundreds of kilometres from the track they selected.
    const route = staleRoute({ waypoints: [
      { id: 'w0', coordinate: [0.02, 1.5], segmentId: 'old-1', segmentIndex: 0 },
      { id: 'w1', coordinate: [0.28, -1.5], segmentId: 'old-3', segmentIndex: 2 }
    ] })
    const result = recoverRoutes([route], graph, geometries)
    expect(result.failed).toEqual([])
    expect(result.routes[0].segmentIds).toEqual(['a', 'b', 'c'])
  })

  it('honours an explicit distance limit and keeps the route unchanged when it fails', () => {
    const route = staleRoute({ waypoints: [{ id: 'w0', coordinate: [-30, 0], segmentId: 'old-1', segmentIndex: 0 }], segmentIds: ['old-1'] })
    expect(recoverRoute(route, graph, geometries, 2000)).toBeNull()
    const empty = recoverRoutes([route], indexPlannerGraph({ segments: [] }), new Map())
    expect(empty.failed).toEqual(['trip'])
    expect(empty.routes[0]).toBe(route)
  })

  it('loads every segment geometry with limited concurrency', async () => {
    let running = 0, peak = 0
    const loaded = await loadAllGeometries(segments, async segment => {
      running++; peak = Math.max(peak, running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running--
      return geometries.get(segment.id)!
    }, 2)
    expect(Array.from(loaded.keys()).sort()).toEqual(['a', 'b', 'c'])
    expect(peak).toBeLessThanOrEqual(2)
  })
})
