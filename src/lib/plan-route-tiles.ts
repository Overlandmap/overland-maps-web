import type { PlannedRoute, PlannerSegment } from './route-planner'
import type { CountryData } from '../types'

export interface PlanRouteTile {
  key: string
  mode: 'land' | 'ferry' | 'shipping'
  name?: string
  countries: string[]
  segmentIds: string[]
  startIndex: number
  endIndex: number
  length_m: number | null
  ferries: Array<{ segmentId: string; name?: string; length_m: number | null }>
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
    const prefix = mode === 'ferry' ? /^ferry\s+/i : mode === 'shipping' ? /^shipping\s+/i : null
    const name = prefix ? segment?.name?.replace(prefix, '').trim() : undefined
    const ferry = mode === 'ferry' ? [{ segmentId: id, name, length_m: length ?? null }] : []
    if (mode !== 'shipping' && countries.length === 1 && previous && previous.mode !== 'shipping' &&
        previous.countries.length === 1 && previous.countries[0] === countries[0] && !(nodes && borderPosts?.has(nodes[index]))) {
      previous.segmentIds.push(id)
      previous.endIndex = index
      previous.length_m = previous.length_m === null || length == null ? null : previous.length_m + length
      previous.ferries.push(...ferry)
      if (mode === 'land') previous.mode = 'land'
    } else {
      const tileMode = mode !== 'shipping' && countries.length === 1 ? 'land' : mode
      tiles.push({ key: `${route.id}:${index}:${id}`, mode: tileMode, name, countries, segmentIds: [id],
        startIndex: index, endIndex: index, length_m: length ?? null, ferries: ferry })
    }
  })
  return tiles
}

export type VisaSwatch = 'visa' | 'evisa' | 'voa' | 'eta'

/**
 * Swatches for the visa situation of a country. Nothing is shown when no visa
 * is needed (visa null or 0) and no ETA applies. Visa codes: 1 at the border,
 * 2 e-visa, 3 at an embassy, 4 hard to get (also an embassy-type visa).
 */
export function visaSwatches(visa: unknown, eta: unknown): VisaSwatch[] {
  const swatches: VisaSwatch[] = []
  const code = visa === null || visa === undefined || visa === '' ? 0 : Number(visa)
  if (code === 1) swatches.push('voa')
  else if (code === 2) swatches.push('evisa')
  else if (code === 3 || code === 4) swatches.push('visa')
  if (eta === true) swatches.push('eta')
  return swatches
}

/** Highlight for the name of a country that is not open, in the colour of its former status swatch. */
export function overlandingNameClass(status: unknown): string {
  if (typeof status !== 'number') return ''
  if (status === 2) return 'compass-name-amber'
  if (status === 0 || status === 1) return 'compass-name-red'
  return ''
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

/**
 * Carnet 2 (required) always shows the CDP icon. Carnet 1 (sometimes required)
 * shows it only on the route's start segment.
 */
export function needsCarnetIcon(status: unknown, isRouteStart = false): boolean {
  const value = Number(status)
  return value === 2 || (isRouteStart && value === 1)
}

export function carnetIconPath(): string {
  return `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/assets/carnet-cdp.svg`
}

/**
 * Counts for the trip list: distinct countries crossed by the route, and how many of
 * them need a visa or an e-visa. Visa on arrival and ETA are not counted.
 */
export function routeCountrySummary(route: PlannedRoute, segmentInfo: (id: string) => PlannerSegment | undefined,
  countries: ReadonlyMap<string, CountryData>): { countryCount: number; visaCount: number } {
  const codes = new Set<string>()
  for (const id of route.segmentIds) {
    for (const code of segmentInfo(id)?.countries || []) codes.add(code.trim().toUpperCase())
  }
  let visaCount = 0
  for (const code of Array.from(codes)) {
    const swatches = visaSwatches(countries.get(code)?.parameters?.visa, undefined)
    if (swatches.includes('visa') || swatches.includes('evisa')) visaCount++
  }
  return { countryCount: codes.size, visaCount }
}
