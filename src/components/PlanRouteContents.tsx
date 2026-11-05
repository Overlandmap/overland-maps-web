'use client'
import { Fragment, useEffect, useState } from 'react'
import type { CountryData } from '../types'
import type { PlannedRoute, PlannerSegment } from '../lib/route-planner'
import { loadCountryData } from '../lib/data-loader'
import { loadBorderPosts, type BorderPostDetail } from '../lib/border-post-data'
import { getBorderPostStatus } from '../lib/border-post-status'
import { getTranslatedCountryName, getTranslatedOverlandingStatus, getTranslatedCarnetStatus, getRoutePopupLabels, getTranslatedLabel, type SupportedLanguage } from '../lib/i18n'
import { groupRouteTiles, planRouteNodes, needsCarnetIcon, overlandingBadgeClass } from '../lib/plan-route-tiles'
import { planLabels } from '../lib/plan-i18n'
import CountryFlag from './CountryFlag'
import { compassLabels } from '../lib/compass-i18n'

interface RouteContentsProps {
  route: PlannedRoute
  language: SupportedLanguage
  segmentInfo: (id: string) => PlannerSegment | undefined
  borderPostForNode?: (nodeId: string) => string
  lengths?: number[] | null
  onOpenCountry?: (code: string, country: CountryData | null) => void
  onOpenBorderPost?: (post: BorderPostDetail) => void
}

type Props = RouteContentsProps & ({
  readOnly: true
  selectedSegments?: never
  onSelect?: never
  onRemoveWaypoint?: never
  onRemoveEnd?: never
} | {
  readOnly?: false
  selectedSegments: string[]
  onSelect: (ids: string[]) => void
  onRemoveWaypoint: (id: string) => void
  onRemoveEnd: (end: 'start' | 'end') => void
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

export function PlanRouteTileList({ route, language, segmentInfo, borderPostForNode, lengths, readOnly = false, selectedSegments = [], onSelect, onRemoveWaypoint, onRemoveEnd,
  onOpenCountry, onOpenBorderPost, countries, borderPosts = new Map() }: Props & { countries: ReadonlyMap<string, CountryData>; borderPosts?: ReadonlyMap<string, BorderPostDetail> }) {
  const labels = planLabels(language)
  const compass = compassLabels(language)
  const unknown = getRoutePopupLabels(language).unknown
  const selected = new Set(selectedSegments)
  const nodes = planRouteNodes(route, segmentInfo)
  const postNodes = new Set((nodes || []).filter(nodeId => borderPosts.has(borderPostForNode?.(nodeId) || nodeId)))
  const tiles = groupRouteTiles(route, segmentInfo, lengths, postNodes)
  return <ol aria-label={readOnly ? `${labels.segments} · ${getTranslatedLabel('border_posts', language)}` : labels.routeContents} className="compass-timeline">
    {tiles.map((tile, tileIndex) => {
      const isSelected = tile.segmentIds.every(id => selected.has(id))
      const flags = readOnly ? [] : (route.waypoints || []).filter(point => point.segmentIndex >= tile.startIndex && point.segmentIndex <= tile.endIndex)
      const nodeId = tile.startIndex > 0 && nodes ? nodes[tile.startIndex] : undefined
      const post = nodeId ? borderPosts.get(borderPostForNode?.(nodeId) || nodeId) : undefined
      const postStatus = post ? getBorderPostStatus(post.is_open, language) : null
      const crossingCountries = Array.from(new Set([...(tiles[tileIndex - 1]?.countries || []), ...tile.countries]))
      const crossingNames = crossingCountries.map(code => {
        const country = countries.get(code.trim().toUpperCase())
        return country ? getTranslatedCountryName(country, language) : code
      }).join(' → ')
      const distanceLabel = tile.mode !== 'shipping'
        ? (tile.length_m === null ? '—' : `${(tile.length_m / 1000).toLocaleString(language, { maximumFractionDigits: 1 })} km`)
        : null
      return <Fragment key={tile.key}>
        {post && postStatus && <li className="compass-crossing">
          <div className="compass-between">
            <span className="compass-smallcaps">{getTranslatedLabel('border_posts', language)}</span>
            <span className={`compass-pill ${post.is_open === 2 ? 'compass-pill-green' : post.is_open === 1 || post.is_open === 3 ? 'compass-pill-amber' : post.is_open === 0 ? 'compass-pill-red' : 'compass-pill-neutral'} ${postStatus.color}`}>● {postStatus.label}</span>
          </div>
          <h3>
            <button type="button" onClick={() => onOpenBorderPost?.(post)} aria-label={post.name || getTranslatedLabel('border_posts', language)} className="compass-crossing-title-btn">
              <span>{post.name || getTranslatedLabel('border_posts', language)}</span>
              <span className="compass-crossing-arrow" aria-hidden="true">↗</span>
            </button>
          </h3>
          <div className="compass-detail">
            {crossingNames ? `${crossingNames} · ${compass.entryInformation}` : compass.entryInformation}
          </div>
          <button type="button" onClick={() => onOpenBorderPost?.(post)} className="compass-crossing-footer">
            <span>{compass.viewCrossingDetails}</span>
            <span aria-hidden="true">→</span>
          </button>
        </li>}
      <li className={`compass-leg-card ${isSelected ? 'compass-leg-selected' : ''}`}>
        <div role={readOnly ? undefined : 'button'} tabIndex={readOnly ? undefined : 0} aria-pressed={readOnly ? undefined : isSelected}
          aria-label={readOnly ? undefined : `${labels.highlightSegments}: ${tile.startIndex + 1}–${tile.endIndex + 1}`}
          onKeyDown={readOnly ? undefined : event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onSelect?.(tile.segmentIds) } }}
          onClick={readOnly ? undefined : () => onSelect?.(tile.segmentIds)}
          className={`compass-leg ${readOnly ? '' : 'cursor-pointer'}`}>
          {tile.mode !== 'land' ? <>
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
            return <div key={code} className="compass-leg-country-row">
              <div className="compass-legicon">
                <CountryFlag countryCode={country?.parameters?.adm0_a3 || country?.id || code} className="compass-flag" />
              </div>
              <div className="compass-legcontent">
                <div className="compass-between">
                  <span className="inline-flex items-center gap-1.5">
                    <button type="button" onClick={event => { event.stopPropagation(); onOpenCountry?.(code, country || null) }}
                      title={overlanding} aria-label={`${name}: ${overlanding}`}
                      className={`compass-country hover:underline ${overlandingBadgeClass(status)}`}>{name}</button>
                    {needsCarnetIcon(carnet) && <span title={carnetStatus} aria-label={`${getTranslatedLabel('carnet', language)}: ${carnetStatus}`}>
                      <svg width="15" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true" className="text-gray-600">
                        <rect x="4" y="2" width="16" height="20" rx="1" /><path d="M8 2v20M11 7h6M11 11h6M11 15h4" />
                      </svg>
                    </span>}
                  </span>
                  {codeIndex === 0 && distanceLabel && <span className="compass-distance">{distanceLabel}</span>}
                </div>
                <div className="compass-between" style={{ marginTop: 6 }}>
                  <span className="compass-detail">{tile.segmentIds.length.toLocaleString(language)} {labels.segments}</span>
                  <span className={`compass-pill ${status === 3 ? 'compass-pill-green' : status === 2 ? 'compass-pill-amber' : status === 1 || status === 0 ? 'compass-pill-red' : 'compass-pill-neutral'}`}>
                    ● {overlanding}
                  </span>
                </div>
              </div>
            </div>
          })}
        </div>
        {flags.length > 0 && <div className="space-y-2 border-t border-gray-100 p-2">{flags.map(point => {
          const index = route.waypoints!.findIndex(item => item.id === point.id)
          const color = index === 0 ? '#22c55e' : index === route.waypoints!.length - 1 ? '#ef4444' : '#ffffff'
          return <div key={point.id} className="flex items-center gap-2 rounded border border-gray-200 bg-gray-50 p-2 text-xs">
            <svg width="15" height="18" viewBox="0 0 32 38" aria-hidden="true" className="shrink-0"><path d="M5 36V3" stroke="#1f2937" strokeWidth="3" /><path d="M6 3H29L23 12L29 21H6Z" fill={color} stroke="#1f2937" strokeWidth="2" /></svg>
            <span className="min-w-0 flex-1" title={point.coordinate.join(', ')}>{labels.waypoint} {index + 1}</span>
            <button type="button" onClick={() => onRemoveWaypoint?.(point.id)} aria-label={`${labels.deleteWaypoint} ${index + 1}`}
              className="rounded px-2 py-1 text-red-700 hover:bg-red-100">{labels.deleteRoute}</button>
          </div>
        })}</div>}
        {!readOnly && (tile.startIndex === 0 || tile.endIndex === route.segmentIds.length - 1) && <div className="flex flex-wrap justify-end gap-2 border-t border-gray-100 px-2 py-1">
          {tile.startIndex === 0 && <button type="button" onClick={() => onRemoveEnd?.('start')} className="rounded px-2 py-1 text-xs text-red-700 hover:bg-red-100">{labels.deleteFirstSegment}</button>}
          {tile.endIndex === route.segmentIds.length - 1 && tile.endIndex !== 0 && <button type="button" onClick={() => onRemoveEnd?.('end')} className="rounded px-2 py-1 text-xs text-red-700 hover:bg-red-100">{labels.deleteLastSegment}</button>}
        </div>}
      </li></Fragment>
    })}
  </ol>
}
