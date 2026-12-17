import { getRoutePopupLabels, getTranslatedLabel, type RoutePopupLabels, type SupportedLanguage } from './i18n'
import { segmentLengthKm } from './route-map'

/** A value is set when it is neither null, undefined nor an empty string. */
const isSet = (value: unknown) => value !== null && value !== undefined && value !== ''

/**
 * Duration line for any mode: "Duration: 3 days", "Duration: 12 hours" or
 * "Duration: 3 days, 12 hours". Nothing when both values are missing.
 */
export function segmentDurationLine(properties: Record<string, unknown>, language: SupportedLanguage): string | null {
  const labels = getRoutePopupLabels(language)
  const days = isSet(properties.duration_days) ? Number(properties.duration_days) : null
  const hours = isSet(properties.duration_hours) ? Number(properties.duration_hours) : null
  const parts: string[] = []
  if (days !== null) parts.push(`${days} ${labels.days}`)
  if (hours !== null) parts.push(`${hours} ${labels.hours}`)
  return parts.length ? `${labels.duration}: ${parts.join(', ')}` : null
}

/** The label of a `shipping_transport` value; a missing or unknown value is "other". */
function shippingTransportLabel(value: unknown, labels: RoutePopupLabels): string {
  switch (value) {
    case 'roro': return labels.roro
    case 'container': return labels.container
    case 'flight': return labels.flight
    case 'truck': return labels.truck
    case 'train': return labels.train
    default: return labels.other
  }
}
/**
 * Popup lines for a segment, depending on its mode. The name is shown by the caller.
 * Land: length in whole km, closed (is_open 0) and temporarily closed (4), restricted (3), unpaved, escort, permit, road speed (1, 2, 4).
 * Shipping: the transport (RoRo, Container, Flight, Truck, Train or Other). Ferry: driver travels separately.
 * Ferry and shipping: bikes only. Ferry: passengers and bicycles only.
 * Every mode: duration.
 */
export function segmentAttributeLines(properties: Record<string, unknown>, language: SupportedLanguage): string[] {
  const labels = getRoutePopupLabels(language)
  const lines: string[] = []
  const mode = properties.mode || 'land'
  if (mode === 'land') {
    const length = segmentLengthKm(properties)
    if (length !== null) lines.push(`${labels.length}: ${Math.round(length).toLocaleString(language)} km`)
    const raw = properties.is_open
    const status = isSet(raw) ? Number(raw) : NaN
    if (status === 0) lines.push(getTranslatedLabel('closed', language))
    else if (status === 4) lines.push(getTranslatedLabel('temp_closed', language))
    else if (status === 3) lines.push(getTranslatedLabel('restricted', language))
    if (properties.unpaved === true) lines.push(labels.unpaved)
    if (properties.escort === true) lines.push(labels.escort)
    if (properties.permit === true) lines.push(labels.permit)
    const roadSpeed = isSet(properties.road_speed) ? Number(properties.road_speed) : null
    if (roadSpeed === 1) lines.push(labels.roadVerySlow)
    else if (roadSpeed === 2) lines.push(labels.roadSlow)
    else if (roadSpeed === 4) lines.push(labels.roadFast)
  } else if (mode === 'shipping') {
    lines.push(shippingTransportLabel(properties.shipping_transport, labels))
    if (properties.bike_only === true) lines.push(labels.bikeOnly)
  } else if (mode === 'ferry') {
    if (properties.driver_excluded === true) lines.push(labels.driverSeparate)
    if (properties.bike_only === true) lines.push(labels.bikeOnly)
    if (properties.passenger_only === true) lines.push(labels.passengerOnly)
  }
  const duration = segmentDurationLine(properties, language)
  if (duration) lines.push(duration)
  return lines
}
