import type { PlannedRoute, PlannerSegment } from './route-planner'

export interface PlanRouteTile {
  key: string
  mode: 'land' | 'ferry' | 'shipping'
  name?: string
  countries: string[]
  segmentIds: string[]
  startIndex: number
  endIndex: number
  length_m: number | null
}

/** Resolve the traversed node at each segment boundary, including reverse travel. */
export function planRouteNodes(route: PlannedRoute, segmentInfo: (id: string) => PlannerSegment | undefined): string[] | null {
  if (!route.segmentIds.length) return []
  if (!route.startNode || !route.endNode) return null
  const nodes = [route.startNode]
  for (const id of route.segmentIds) {
    const segment = segmentInfo(id), current = nodes[nodes.length - 1]
    if (!segment) return null
    if (segment.start_node === current) nodes.push(segment.end_node)
    else if (segment.end_node === current) nodes.push(segment.start_node)
    else return null
  }
  return nodes[nodes.length - 1] === route.endNode ? nodes : null
}

/** Group traversals, preserving order and counting repeated segments each time. */
export function groupRouteTiles(route: PlannedRoute, segmentInfo: (id: string) => PlannerSegment | undefined, lengths?: number[] | null,
  borderPosts?: ReadonlySet<string>): PlanRouteTile[] {
  const tiles: PlanRouteTile[] = []
  const nodes = borderPosts?.size ? planRouteNodes(route, segmentInfo) : null
  route.segmentIds.forEach((id, index) => {
    const segment = segmentInfo(id)
    const mode = segment?.mode || 'land'
    const countries = Array.from(new Set(segment?.countries || []))
    const length = lengths ? lengths[index] : lengths === null && (index === 0 || index === route.segmentIds.length - 1) ? null : segment?.length_m ?? null
    const previous = tiles[tiles.length - 1]
    if (mode === 'land' && countries.length === 1 && previous?.mode === 'land' &&
        previous.countries.length === 1 && previous.countries[0] === countries[0] && !(nodes && borderPosts?.has(nodes[index]))) {
      previous.segmentIds.push(id)
      previous.endIndex = index
      previous.length_m = previous.length_m === null || length == null ? null : previous.length_m + length
    } else {
      const prefix = mode === 'ferry' ? /^ferry\s+/i : mode === 'shipping' ? /^shipping\s+/i : null
      const name = prefix ? segment?.name?.replace(prefix, '').trim() : undefined
      tiles.push({ key: `${route.id}:${index}:${id}`, mode, name, countries, segmentIds: [id],
        startIndex: index, endIndex: index, length_m: length ?? null })
    }
  })
  return tiles
}

export function overlandingBadgeClass(status: unknown): string {
  switch (status) {
    case 3: return 'bg-green-500 text-white'
    case 2: return 'bg-yellow-500 text-white'
    case 1: return 'bg-red-500 text-white'
    case 0: return 'bg-black text-white'
    default: return 'bg-gray-100 text-gray-800'
  }
}

export function needsCarnetIcon(status: unknown): boolean { return Number(status) === 1 || Number(status) === 2 }
