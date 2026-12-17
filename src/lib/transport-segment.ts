import type { PlannerSegment } from './route-planner'
import { getRoutePopupLabels, getTranslatedLabel, type SupportedLanguage } from './i18n'
import { routeUrls } from './route-urls'

/** Ferry and shipping segments have their own viewer, reached from the map and the trip list. */
export type TransportMode = 'ferry' | 'shipping'

export interface TransportRow {
  label: string
  value: string
  /** Comments can be several lines long. */
  multiline?: boolean
}

const isSet = (value: unknown) => value !== null && value !== undefined && value !== ''

/**
 * Rows of the ferry or shipping viewer, in display order. A field is shown when it is not null.
 * A shipping segment always shows its transport type: a missing value is "Other".
 *   Ferry: comment, bike only, driver must travel separately.
 *   Shipping: comment, transport, bike only.
 */
export function transportRows(segment: PlannerSegment, mode: TransportMode, language: SupportedLanguage): TransportRow[] {
  const labels = getRoutePopupLabels(language)
  const yesNo = (value: boolean) => value ? labels.yes : labels.no
  const rows: TransportRow[] = []
  const comment = typeof segment.comment === 'string' ? segment.comment.trim() : ''
  if (comment) rows.push({ label: getTranslatedLabel('comment', language), value: comment, multiline: true })
  if (mode === 'shipping') {
    const transport = segment.shipping_transport
    const value = transport === 'roro' ? labels.roro : transport === 'container' ? labels.container
      : transport === 'flight' ? labels.flight : transport === 'truck' ? labels.truck
      : transport === 'train' ? labels.train : labels.other
    rows.push({ label: labels.transport, value })
  }
  if (isSet(segment.bike_only)) rows.push({ label: labels.bikeOnly, value: yesNo(segment.bike_only === true) })
  if (mode === 'ferry' && isSet(segment.driver_excluded)) {
    rows.push({ label: labels.driverSeparate, value: yesNo(segment.driver_excluded === true) })
  }
  return rows
}

/** Only an explicit status of 0 marks a ferry or shipping segment as closed. */
export function transportIsClosed(segment: PlannerSegment): boolean {
  return segment.is_open === 0
}

let segmentsById: Promise<Map<string, PlannerSegment>> | null = null

/** A segment from the routing graph, which carries the hand-maintained attributes. Null when it is unknown. */
export function loadTransportSegment(id: string): Promise<PlannerSegment | null> {
  if (!segmentsById) {
    segmentsById = fetch(routeUrls().graph)
      .then(response => {
        if (!response.ok) throw new Error(`Route graph HTTP ${response.status}`)
        return response.json() as Promise<{ segments: PlannerSegment[] }>
      })
      .then(graph => new Map(graph.segments.map(segment => [segment.id, segment] as const)))
      .catch(error => {
        segmentsById = null
        throw error
      })
  }
  return segmentsById.then(map => map.get(id) ?? null)
}
