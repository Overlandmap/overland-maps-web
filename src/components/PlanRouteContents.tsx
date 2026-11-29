'use client'
import { Fragment, useEffect, useState } from 'react'
import type { CountryData } from '../types'
import type { PlannedRoute, PlannerSegment } from '../lib/route-planner'
import { loadCountryData } from '../lib/data-loader'
import { loadBorderPosts, type BorderPostDetail } from '../lib/border-post-data'
import { getBorderPostStatus } from '../lib/border-post-status'
import { getTranslatedCountryName, getTranslatedOverlandingStatus, getTranslatedCarnetStatus, getTranslatedVisaStatus, getTranslatedVisaComment, getRoutePopupLabels, getTranslatedLabel, type SupportedLanguage } from '../lib/i18n'
import { groupRouteTiles, planRouteNodes, needsCarnetIcon, carnetIconPath, overlandingNameClass, visaSwatches, routeCountrySummary, type VisaSwatch } from '../lib/plan-route-tiles'
import { planLabels } from '../lib/plan-i18n'
import CountryFlag from './CountryFlag'

interface RouteContentsProps {
  route: PlannedRoute
  language: SupportedLanguage
  segmentInfo: (id: string) => PlannerSegment | undefined
  borderPostForNode?: (nodeId: string) => string
  lengths?: number[] | null
  onOpenCountry?: (code: string, country: CountryData | null) => void
  onOpenBorderPost?: (post: BorderPostDetail) => void
  onSelectFerry?: (segmentId: string) => void
}

type Props = RouteContentsProps & ({
  readOnly: true
  selectedSegments?: never
  onSelect?: never
  onRemoveWaypoint?: never
} | {
  readOnly?: false
  selectedSegments: string[]
  onSelect: (ids: string[]) => void
  onRemoveWaypoint: (id: string) => void
})

function TransportIcon({ mode }: { mode: 'ferry' | 'shipping' }) {
  if (mode === 'ferry') return <span aria-hidden="true">≈</span>
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
    <path d="M22 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L14 19v-5.5Z" />
  </svg>
}

export default function PlanRouteContents(props: Props) {
  const [countries, setCountries] = useState<Map<string, CountryData>>(new Map())
  const [borderPosts, setBorderPosts] = useState<Map<string, BorderPostDetail>>(new Map())
  useEffect(() => {
    let active = true
    loadCountryData().then(data => {
      if (!active) return
      const lookup = new Map<string, CountryData>()
      data.countries.forEach(country => {
        for (const code of [country.id, country.parameters?.adm0_a3, country.iso_a3]) {
          if (typeof code === 'string' && code.trim()) lookup.set(code.trim().toUpperCase(), country)
        }
      })
      setCountries(lookup)
    }).catch(error => console.error('Could not load route country details:', error))
    return () => { active = false }
  }, [])
  useEffect(() => {
    let active = true
    loadBorderPosts().then(posts => { if (active) setBorderPosts(new Map(Object.entries(posts))) })
    return () => { active = false }
  }, [])
  return <PlanRouteTileList {...props} countries={countries} borderPosts={borderPosts} />
}

export function PlanRouteTileList({ route, language, segmentInfo, borderPostForNode, lengths, readOnly = false, selectedSegments = [], onSelect, onRemoveWaypoint,
  onOpenCountry, onOpenBorderPost, onSelectFerry, countries, borderPosts = new Map() }: Props & { countries: ReadonlyMap<string, CountryData>; borderPosts?: ReadonlyMap<string, BorderPostDetail> }) {
  const labels = planLabels(language)
  const visaSwatchLabel = (swatch: VisaSwatch) =>
    swatch === 'visa' ? getTranslatedLabel('visa', language) : swatch === 'evisa' ? 'e-visa' : swatch === 'voa' ? 'VOA' : 'ETA'
  const unknown = getRoutePopupLabels(language).unknown
  const selected = new Set(selectedSegments)
  const nodes = planRouteNodes(route, segmentInfo)
  const postNodes = new Set((nodes || []).filter(nodeId => borderPosts.has(borderPostForNode?.(nodeId) || nodeId)))
  const tiles = groupRouteTiles(route, segmentInfo, lengths, postNodes)
  const waypoints = route.waypoints || []
  const lastWaypointIndex = waypoints.length - 1
  const waypointName = (index: number) => index === 0 ? labels.startPoint : index === lastWaypointIndex ? labels.endPoint : `${labels.waypoint} ${index + 1}`
  const waypointRow = (point: (typeof waypoints)[number]) => {
    const index = waypoints.findIndex(item => item.id === point.id)
    const color = index === 0 ? '#22c55e' : index === lastWaypointIndex ? '#ef4444' : '#ffffff'
    return <div key={point.id} className="flex items-center gap-2 rounded border border-gray-200 bg-gray-50 p-2 text-xs">
      <svg width="15" height="18" viewBox="0 0 32 38" aria-hidden="true" className="shrink-0"><path d="M5 36V3" stroke="#1f2937" strokeWidth="3" /><path d="M6 3H29L23 12L29 21H6Z" fill={color} stroke="#1f2937" strokeWidth="2" /></svg>
      <span className="min-w-0 flex-1" title={point.coordinate.join(', ')}>{waypointName(index)}</span>
      <button type="button" onClick={() => onRemoveWaypoint?.(point.id)} aria-label={`${labels.deleteWaypoint} ${waypointName(index)}`}
        className="rounded px-2 py-1 text-red-700 hover:bg-red-100">{labels.deleteRoute}</button>
    </div>
  }
  const firstWaypoint = !readOnly && waypoints.length ? waypoints[0] : null
  const lastWaypoint = !readOnly && lastWaypointIndex > 0 ? waypoints[lastWaypointIndex] : null
  return <ol aria-label={readOnly ? `${labels.segments} · ${getTranslatedLabel('border_posts', language)}` : labels.routeContents} className="compass-timeline">
    {firstWaypoint && <li>{waypointRow(firstWaypoint)}</li>}
    {tiles.map((tile, tileIndex) => {
      const isSelected = tile.segmentIds.every(id => selected.has(id))
      // The first and last waypoints are listed at the top and bottom, so they are left out of the tile rows.
      const flags = readOnly ? [] : waypoints.filter((point, index) => index !== 0 && index !== lastWaypointIndex && point.segmentIndex >= tile.startIndex && point.segmentIndex <= tile.endIndex)
      const nodeId = tile.startIndex > 0 && nodes ? nodes[tile.startIndex] : undefined
      const post = nodeId ? borderPosts.get(borderPostForNode?.(nodeId) || nodeId) : undefined
      const postStatus = post ? getBorderPostStatus(post.is_open, language) : null
      const crossingCountries = Array.from(new Set([...(tiles[tileIndex - 1]?.countries || []), ...tile.countries]))
      const crossingNames = crossingCountries.map(code => {
        const country = countries.get(code.trim().toUpperCase())
        return country ? getTranslatedCountryName(country, language) : code
      }).join(' → ')
      const isCountryTile = tile.countries.length === 1
      const distanceLabel = tile.mode !== 'shipping'
        ? (tile.length_m === null ? '—' : `${(tile.length_m / 1000).toLocaleString(language, isCountryTile ? { maximumFractionDigits: 0 } : { maximumFractionDigits: 1 })} km`)
        : null
      return <Fragment key={tile.key}>
        {post && postStatus && <li className="compass-crossing compass-crossing-compact">
          <button type="button" onClick={() => onOpenBorderPost?.(post)} title={post.name || getTranslatedLabel('border_posts', language)}
            className="compass-crossing-title-btn">
            <span>{post.name || getTranslatedLabel('border_posts', language)}</span>
          </button>
          <span className={`compass-pill ${post.is_open === 2 ? 'compass-pill-green' : post.is_open === 1 || post.is_open === 3 ? 'compass-pill-amber' : post.is_open === 0 ? 'compass-pill-red' : 'compass-pill-neutral'} ${postStatus.color}`}>● {postStatus.label}</span>
        </li>}
      <li className={`compass-leg-card ${isSelected ? 'compass-leg-selected' : ''}`}>
        <div role={readOnly ? undefined : 'button'} tabIndex={readOnly ? undefined : 0} aria-pressed={readOnly ? undefined : isSelected}
          aria-label={readOnly ? undefined : `${labels.highlightSegments}: ${tile.startIndex + 1}–${tile.endIndex + 1}`}
          onKeyDown={readOnly ? undefined : event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onSelect?.(tile.segmentIds) } }}
          onClick={readOnly ? undefined : () => onSelect?.(tile.segmentIds)}
          className={`compass-leg ${readOnly ? '' : 'cursor-pointer'}`}>
          {tile.mode !== 'land' && !isCountryTile ? <>
            {readOnly ? (
              <div className="compass-legicon" role="img" aria-label={labels[tile.mode]} title={labels[tile.mode]}>
                <TransportIcon mode={tile.mode} />
              </div>
            ) : (
              <button type="button" onClick={event => { event.stopPropagation(); onSelect?.(tile.segmentIds) }} aria-pressed={isSelected}
                aria-label={`${labels.highlightSegments}: ${tile.startIndex + 1}–${tile.endIndex + 1}`}
                className="compass-legicon">
                <span role="img" aria-label={labels[tile.mode]} title={labels[tile.mode]}><TransportIcon mode={tile.mode} /></span>
              </button>
            )}
            <div className="compass-legcontent">
              <div className="compass-between">
                <span className="compass-country">{tile.name || labels[tile.mode]}</span>
                {distanceLabel && <span className="compass-distance">{distanceLabel}</span>}
              </div>
              <div className="compass-detail">
                {crossingNames ? `${labels[tile.mode]} · ${crossingNames}` : labels[tile.mode]}
              </div>
            </div>
          </> : tile.countries.length === 0 ? <>
            <div className="compass-legicon">🌍</div>
            <div className="compass-legcontent">
              <div className="compass-between">
                <span className="compass-country">{unknown}</span>
                {distanceLabel && <span className="compass-distance">{distanceLabel}</span>}
              </div>
              <div className="compass-detail">{tile.segmentIds.length.toLocaleString(language)} {labels.segments}</div>
            </div>
          </> : tile.countries.map((code, codeIndex) => {
            const country = countries.get(code.trim().toUpperCase())
            const status = country?.parameters?.overlanding
            const name = country ? getTranslatedCountryName(country, language) : code
            const overlanding = getTranslatedOverlandingStatus(status ?? NaN, language)
            const carnet = country?.parameters?.carnet
            const carnetStatus = getTranslatedCarnetStatus(carnet, language)
            const visa = country?.parameters?.visa
            const eta = country?.parameters?.eta === true
            const swatches = visaSwatches(visa, eta)
            // The status is only spelled out when a visa is needed; otherwise only the comment is shown.
            const visaRequired = swatches.some(swatch => swatch !== 'eta')
            const visaStatus = visaRequired ? [getTranslatedVisaStatus(visa ?? null, language), ...(eta ? ['ETA'] : [])].join(' · ') : ''
            const visaComment = (country ? getTranslatedVisaComment(country, language) : null)?.trim() || ''
            return <div key={code} className="compass-leg-country-row">
              <div className="compass-legicon">
                <CountryFlag countryCode={country?.parameters?.adm0_a3 || country?.id || code} className="compass-flag" />
              </div>
              <div className="compass-legcontent">
                <div className="compass-between">
                  <span className="inline-flex items-center gap-1.5">
                    <button type="button" onClick={event => { event.stopPropagation(); onOpenCountry?.(code, country || null) }}
                      title={overlanding} aria-label={`${name}: ${overlanding}`}
                      className={`compass-country hover:underline ${overlandingNameClass(status)}`}>{name}</button>
                    {swatches.map(swatch => <span key={swatch} className="compass-pill compass-pill-neutral">{visaSwatchLabel(swatch)}</span>)}
                    {needsCarnetIcon(carnet, tile.startIndex === 0) &&
                      <img src={carnetIconPath()} width={26} height={16} alt="CDP" title={carnetStatus}
                        aria-label={`${getTranslatedLabel('carnet', language)}: ${carnetStatus}`} className="shrink-0" />}
                  </span>
                  {codeIndex === 0 && distanceLabel && <span className="compass-distance">{distanceLabel}</span>}
                </div>
                {(visaStatus || visaComment) && <div className="compass-detail compass-visa-note">
                  {visaStatus && <strong>{visaStatus}</strong>}{visaStatus && visaComment ? ' ' : ''}{visaComment}
                </div>}
              </div>
            </div>
          })}
          {isCountryTile && tile.ferries.length > 0 && <div className="compass-ferry-list">
            {tile.ferries.map((ferry, ferryIndex) => {
              const ferryName = ferry.name || labels.ferry
              const ferryDistance = ferry.length_m === null ? '—' : `${(ferry.length_m / 1000).toLocaleString(language, { maximumFractionDigits: 1 })} km`
              const ferrySelected = selected.has(ferry.segmentId)
              return <button key={`${ferry.segmentId}:${ferryIndex}`} type="button"
                aria-pressed={ferrySelected}
                onClick={event => {
                  event.stopPropagation()
                  if (!readOnly) onSelect?.([ferry.segmentId])
                  onSelectFerry?.(ferry.segmentId)
                }}
                className={`compass-ferry-row ${ferrySelected ? 'compass-ferry-selected' : ''}`}>
                <span className="inline-flex min-w-0 items-center gap-2">
                  <TransportIcon mode="ferry" />
                  <span className="truncate">{ferryName}</span>
                </span>
                <span>{ferryDistance}</span>
              </button>
            })}
          </div>}
        </div>
        {flags.length > 0 && <div className="space-y-2 border-t border-gray-100 p-2">{flags.map(waypointRow)}</div>}
      </li></Fragment>
    })}
    {lastWaypoint && <li>{waypointRow(lastWaypoint)}</li>}
  </ol>
}

/** Distance, number of countries and number of visa countries, shown under the trip name in the trip list. */
export function PlanRouteSummary({ route, language, segmentInfo }: { route: PlannedRoute; language: SupportedLanguage; segmentInfo: (id: string) => PlannerSegment | undefined }) {
  const [countries, setCountries] = useState<Map<string, CountryData>>(new Map())
  useEffect(() => {
    let active = true
    loadCountryData().then(data => {
      if (!active) return
      const lookup = new Map<string, CountryData>()
      data.countries.forEach(country => {
        for (const code of [country.id, country.parameters?.adm0_a3, country.iso_a3]) {
          if (typeof code === 'string' && code.trim()) lookup.set(code.trim().toUpperCase(), country)
        }
      })
      setCountries(lookup)
    }).catch(error => console.error('Could not load route country details:', error))
    return () => { active = false }
  }, [])
  const labels = planLabels(language)
  const { countryCount, visaCount } = routeCountrySummary(route, segmentInfo, countries)
  const km = route.distance_m === undefined ? '—' : Math.round(route.distance_m / 1000).toLocaleString(language)
  return <p className="text-xs text-gray-500">{km} km · {countryCount.toLocaleString(language)} {labels.countries} · {visaCount.toLocaleString(language)} {labels.visas}</p>
}
