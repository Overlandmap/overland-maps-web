import { readFileSync } from 'fs'
import { join } from 'path'
import type { TransportMode } from './transport-segment'

/**
 * Segment IDs of one mode, read from the routing graph when the site is built.
 * The static export needs every /ferry/<id> and /shipping/<id> page listed in advance.
 */
export function transportSegmentIds(mode: TransportMode): string[] {
  try {
    const graph = JSON.parse(readFileSync(join(process.cwd(), 'public', 'routes.pmtiles.graph.json'), 'utf8'))
    return (graph.segments as Array<{ id: string; mode?: string }>)
      .filter(segment => segment.mode === mode)
      .map(segment => segment.id)
  } catch (error) {
    console.error(`Could not list ${mode} segments for static pages:`, error)
    return []
  }
}
