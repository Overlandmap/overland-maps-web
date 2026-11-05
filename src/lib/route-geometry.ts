import { routeVertices, type IndexedGraph, type PlannedRoute, type PlannerSegment, type RouteCoordinate } from './route-planner'

const RAD = Math.PI / 180
const EARTH_RADIUS_M = 6371008.8
const BLOCK_SIZE = 64

function metres(a: RouteCoordinate, b: RouteCoordinate): number {
  const dlat = (b[1] - a[1]) * RAD, dlon = (b[0] - a[0]) * RAD
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dlon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

interface Block { from: number; to: number; minX: number; maxX: number; minY: number; maxY: number }
export interface SegmentGeometry { coordinates: RouteCoordinate[]; cumulative: Float64Array; total: number; blocks: Block[] }
export interface Projection { coordinate: RouteCoordinate; index: number; fraction: number; along: number }

export function prepareSegmentGeometry(coordinates: RouteCoordinate[]): SegmentGeometry {
  if (coordinates.length < 2 || coordinates.some(p => !Array.isArray(p) || p.length < 2 || !p.slice(0, 2).every(Number.isFinite))) throw new Error('Invalid route segment geometry')
  const cumulative = new Float64Array(coordinates.length)
  for (let i = 1; i < coordinates.length; i++) cumulative[i] = cumulative[i - 1] + metres(coordinates[i - 1], coordinates[i])
  const blocks: Block[] = []
  for (let from = 0; from < coordinates.length - 1; from += BLOCK_SIZE) {
    const to = Math.min(coordinates.length - 1, from + BLOCK_SIZE)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (let i = from; i <= to; i++) {
      minX = Math.min(minX, coordinates[i][0]); maxX = Math.max(maxX, coordinates[i][0])
      minY = Math.min(minY, coordinates[i][1]); maxY = Math.max(maxY, coordinates[i][1])
    }
    blocks.push({ from, to, minX, maxX, minY, maxY })
  }
  return { coordinates, cumulative, total: cumulative[cumulative.length - 1], blocks }
}

/** Project in a local metre-scale plane, using blocks to avoid scanning every point during dragging. */
export function projectOntoSegment(geometry: SegmentGeometry, point: RouteCoordinate): Projection {
  const xScale = Math.max(1e-9, Math.cos(point[1] * RAD))
  let bestDistance = Infinity, best: Projection | null = null
  for (const block of geometry.blocks) {
    const dx = Math.max(block.minX - point[0], 0, point[0] - block.maxX) * xScale
    const dy = Math.max(block.minY - point[1], 0, point[1] - block.maxY)
    if (dx * dx + dy * dy > bestDistance) continue
    for (let i = block.from; i < block.to; i++) {
      const a = geometry.coordinates[i], b = geometry.coordinates[i + 1]
      const ax = (a[0] - point[0]) * xScale, ay = a[1] - point[1]
      const bx = (b[0] - a[0]) * xScale, by = b[1] - a[1]
      const denominator = bx * bx + by * by
      const fraction = denominator ? Math.max(0, Math.min(1, -(ax * bx + ay * by) / denominator)) : 0
      const distance = (ax + bx * fraction) ** 2 + (ay + by * fraction) ** 2
      if (distance < bestDistance) {
        const coordinate: RouteCoordinate = [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction]
        bestDistance = distance
        const edgeLength = geometry.cumulative[i + 1] - geometry.cumulative[i]
        best = { coordinate, index: i, fraction, along: geometry.cumulative[i] + Math.min(edgeLength, metres(a, coordinate)) }
      }
    }
  }
  return best!
}

function sliceBetween(geometry: SegmentGeometry, first: Projection, last: Projection): RouteCoordinate[] {
  if (first.along > last.along) return sliceBetween(geometry, last, first).reverse()
  const output = [first.coordinate]
  for (let i = first.index + 1; i <= last.index; i++) output.push(geometry.coordinates[i])
  const previous = output[output.length - 1]
  if (previous[0] !== last.coordinate[0] || previous[1] !== last.coordinate[1]) output.push(last.coordinate)
  return output
}

function endpoint(geometry: SegmentGeometry, end: 'start' | 'end'): Projection {
  const index = end === 'start' ? 0 : geometry.coordinates.length - 2
  return { coordinate: geometry.coordinates[end === 'start' ? 0 : geometry.coordinates.length - 1], index,
    fraction: end === 'start' ? 0 : 1, along: end === 'start' ? 0 : geometry.total }
}

export interface TrimmedRoute {
  fullSegmentIds: string[]
  features: GeoJSON.FeatureCollection<GeoJSON.LineString | GeoJSON.Point, { id: string }>
  lengths: number[]
  distance_m: number
}

/** Includes all inputs that affect the saved route's display geometry. */
export function displayGeometryKey(route: PlannedRoute, version: string): string {
  return JSON.stringify([version, route.segmentIds, route.startNode, route.endNode,
    route.waypoints?.map(point => [point.segmentIndex, point.coordinate, point.direction])])
}

/** Assemble each traversal in route order, retaining endpoint trimming and repeats. */
export function fullRouteGeometry(route: PlannedRoute, graph: IndexedGraph, geometries: ReadonlyMap<string, SegmentGeometry>): GeoJSON.FeatureCollection<GeoJSON.LineString | GeoJSON.Point> {
  const trimmed = trimRouteGeometry(route, graph, geometries)
  const vertices = routeVertices(route, graph)
  if (!vertices) throw new Error('Route connectivity is unavailable')
  if (route.segmentIds.length <= 1) return trimmed.features
  const middle: GeoJSON.Feature<GeoJSON.LineString>[] = route.segmentIds.slice(1, -1).map((id, offset) => {
    const index = offset + 1, segment = graph.segments.get(id), geometry = geometries.get(id)
    if (!segment || !geometry) throw new Error(`Missing geometry for ${id}`)
    const coordinates = segment.start_node === vertices[index] ? geometry.coordinates : [...geometry.coordinates].reverse()
    return { type: 'Feature', properties: { id }, geometry: { type: 'LineString', coordinates } }
  })
  return { type: 'FeatureCollection', features: [trimmed.features.features[0], ...middle, trimmed.features.features[1]] }
}

/** Build endpoint fragments in route order, retaining full repeated traversals. */
export function trimRouteGeometry(route: PlannedRoute, graph: IndexedGraph, geometries: ReadonlyMap<string, SegmentGeometry>): TrimmedRoute {
  const ids = route.segmentIds, vertices = routeVertices(route, graph), points = route.waypoints || []
  if (!ids.length) return { fullSegmentIds: [], features: { type: 'FeatureCollection', features: [] }, lengths: [], distance_m: 0 }
  if (!vertices || !points.length) throw new Error('Route waypoints or connectivity are unavailable')
  const first = geometries.get(ids[0]), last = geometries.get(ids[ids.length - 1])
  if (!first || !last) throw new Error('Route endpoint geometry is unavailable')
  const firstProjection = projectOntoSegment(first, points[0].coordinate)
  const lastProjection = projectOntoSegment(last, points[points.length - 1].coordinate)
  const lengths = ids.map(id => graph.segments.get(id)!.length_m)
  const fragments: Array<{ id: string; coordinates: RouteCoordinate[] }> = []
  if (ids.length === 1) {
    fragments.push({ id: ids[0], coordinates: sliceBetween(first, firstProjection, lastProjection) })
    lengths[0] = first.total ? lengths[0] * Math.abs(lastProjection.along - firstProjection.along) / first.total : 0
  } else {
    const startDirection = points[0].direction || (graph.segments.get(ids[0])!.start_node === vertices[0] ? 'forward' : 'reverse')
    const lastIndex = ids.length - 1
    const endDirection = points[points.length - 1].direction || (graph.segments.get(ids[lastIndex])!.start_node === vertices[lastIndex] ? 'forward' : 'reverse')
    const firstEnd = endpoint(first, startDirection === 'forward' ? 'end' : 'start')
    const lastStart = endpoint(last, endDirection === 'forward' ? 'start' : 'end')
    fragments.push({ id: ids[0], coordinates: sliceBetween(first, firstProjection, firstEnd) })
    fragments.push({ id: ids[lastIndex], coordinates: sliceBetween(last, lastStart, lastProjection) })
    lengths[0] = first.total ? lengths[0] * Math.abs(firstEnd.along - firstProjection.along) / first.total : 0
    lengths[lastIndex] = last.total ? lengths[lastIndex] * Math.abs(lastProjection.along - lastStart.along) / last.total : 0
  }
  const fullSegmentIds = Array.from(new Set(ids.slice(1, -1)))
  return { fullSegmentIds, lengths, distance_m: lengths.reduce((sum, length) => sum + length, 0),
    features: { type: 'FeatureCollection', features: fragments.map(fragment => ({
      type: 'Feature', properties: { id: fragment.id }, geometry: fragment.coordinates.length === 1
        ? { type: 'Point', coordinates: fragment.coordinates[0] }
        : { type: 'LineString', coordinates: fragment.coordinates }
    })) } }
}

/** Fetch one indexed geometry record; servers that ignore Range are supported. */
export class RouteGeometryStore {
  private cache = new Map<string, Promise<SegmentGeometry>>()
  private loaded = new Map<string, SegmentGeometry>()
  private wholeFile: Promise<ArrayBuffer> | null = null
  constructor(private readonly url: string, private readonly version?: string) {}

  peek(segmentId: string): SegmentGeometry | undefined { return this.loaded.get(segmentId) }

  get(segment: PlannerSegment): Promise<SegmentGeometry> {
    const existing = this.cache.get(segment.id)
    if (existing) return existing
    const request = this.load(segment).then(geometry => { this.loaded.set(segment.id, geometry); return geometry })
      .catch(error => { this.cache.delete(segment.id); throw error })
    this.cache.set(segment.id, request)
    return request
  }

  private async load(segment: PlannerSegment): Promise<SegmentGeometry> {
    const offset = segment.geometry_offset, length = segment.geometry_length
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset! < 0 || length! <= 0) throw new Error('The route graph does not contain geometry offsets')
    const start = offset!, size = length!
    let bytes: ArrayBuffer
    if (this.wholeFile) bytes = (await this.wholeFile).slice(start, start + size)
    else {
      const url = this.version ? `${this.url}${this.url.includes('?') ? '&' : '?'}v=${encodeURIComponent(this.version)}` : this.url
      const response = await fetch(url, { headers: { Range: `bytes=${start}-${start + size - 1}` } })
      if (!response.ok) throw new Error(`Route geometry HTTP ${response.status}`)
      if (response.status === 206) {
        const content = await response.arrayBuffer()
        const range = response.headers.get('Content-Range')
        // Some cross-origin servers do not expose Content-Range to JavaScript.
        // The record ID and geometry digest below still validate the result.
        if ((range && !range.startsWith(`bytes ${start}-${start + size - 1}/`)) || content.byteLength !== size) throw new Error('Invalid route geometry range')
        bytes = content
      } else if (response.status === 200) {
        if (!this.wholeFile) this.wholeFile = response.arrayBuffer().catch(error => { this.wholeFile = null; throw error })
        else void response.body?.cancel().catch(() => {})
        const content = await this.wholeFile
        if (content.byteLength < start + size) throw new Error('Route geometry response does not contain the requested segment')
        bytes = content.slice(start, start + size)
      } else throw new Error('Route geometry response does not contain the requested segment')
    }
    const record = JSON.parse(new TextDecoder().decode(bytes))
    if (record.id !== segment.id || (segment.legacy_id && record.legacy_id !== segment.legacy_id)) throw new Error('Route geometry does not match the route graph')
    return prepareSegmentGeometry(record.coordinates)
  }
}
