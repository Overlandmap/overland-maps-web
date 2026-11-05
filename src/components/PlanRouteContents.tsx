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
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-blue-700">
    {mode === 'ferry' ? <>
      <path d="M4 12V6h16v6M9 6V3h6v3M12 9v10M3 13l9-3 9 3-3 6H6Z" />
      <path d="M2 21q2-2 4 0t4 0t4 0t4 0t4 0" />
    </> : <path d="M22 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L14 19v-5.5Z" />}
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
  const unknown = getRoutePopupLabels(language).unknown
  const selected = new Set(selectedSegments)
  const nodes = planRouteNodes(route, segmentInfo)
  const postNodes = new Set((nodes || []).filter(nodeId => borderPosts.has(borderPostForNode?.(nodeId) || nodeId)))
  const tiles = groupRouteTiles(route, segmentInfo, lengths, postNodes)
  return <ol aria-label={readOnly ? `${labels.segments} · ${getTranslatedLabel('border_posts', language)}` : labels.routeContents} className="mt-2 space-y-2 border-t border-gray-200 pt-2">
    {tiles.map(tile => {
      const isSelected = tile.segmentIds.every(id => selected.has(id))
      const flags = readOnly ? [] : (route.waypoints || []).filter(point => point.segmentIndex >= tile.startIndex && point.segmentIndex <= tile.endIndex)
      const nodeId = tile.startIndex > 0 && nodes ? nodes[tile.startIndex] : undefined
      const post = nodeId ? borderPosts.get(borderPostForNode?.(nodeId) || nodeId) : undefined
      const postStatus = post ? getBorderPostStatus(post.is_open, language) : null
      return <Fragment key={tile.key}>
        {post && postStatus && <li className="ml-3 flex items-center gap-2 rounded border border-gray-200 bg-gray-50 p-2 text-sm">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true" className="shrink-0 text-gray-600"><path d="M4 21V7h16v14M3 7l9-4 9 4M8 21v-7h8v7M8 10h.01M16 10h.01" /></svg>
          <button type="button" onClick={() => onOpenBorderPost?.(post)} className="min-w-0 flex-1 text-left font-medium text-blue-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
            {post.name || getTranslatedLabel('border_posts', language)}
          </button>
          <span className={`shrink-0 rounded px-2 py-1 text-xs font-medium ${postStatus.color}`}>{postStatus.label}</span>
        </li>}
      <li className={`overflow-hidden rounded border ${isSelected ? 'border-yellow-500 bg-yellow-50 ring-1 ring-yellow-500' : 'border-gray-200 bg-white'}`}>
        <div role={readOnly ? undefined : 'button'} tabIndex={readOnly ? undefined : 0} aria-pressed={readOnly ? undefined : isSelected}
          aria-label={readOnly ? undefined : `${labels.highlightSegments}: ${tile.startIndex + 1}–${tile.endIndex + 1}`}
          onKeyDown={readOnly ? undefined : event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onSelect?.(tile.segmentIds) } }}
          onClick={readOnly ? undefined : () => onSelect?.(tile.segmentIds)}
          className={`flex w-full items-center gap-2 p-2 text-left ${readOnly ? '' : 'cursor-pointer hover:bg-gray-50'}`}>
          {tile.mode !== 'land' && (readOnly
            ? <span role="img" aria-label={labels[tile.mode]} title={labels[tile.mode]}><TransportIcon mode={tile.mode} /></span>
            : <button type="button" onClick={event => { event.stopPropagation(); onSelect?.(tile.segmentIds) }} aria-pressed={isSelected}
            aria-label={`${labels.highlightSegments}: ${tile.startIndex + 1}–${tile.endIndex + 1}`}
            className="shrink-0 rounded p-1 text-gray-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
            <span role="img" aria-label={labels[tile.mode]} title={labels[tile.mode]}><TransportIcon mode={tile.mode} /></span>
          </button>)}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {tile.mode !== 'land' ? <span className="text-sm font-medium">{tile.name || labels[tile.mode]}</span>
              : tile.countries.length === 0 ? <span className="px-2 py-1 text-sm text-gray-500">{unknown}</span> : tile.countries.map(code => {
              const country = countries.get(code.trim().toUpperCase())
              const status = country?.parameters?.overlanding
              const name = country ? getTranslatedCountryName(country, language) : code
              const overlanding = getTranslatedOverlandingStatus(status ?? NaN, language)
              const carnet = country?.parameters?.carnet
              const carnetStatus = getTranslatedCarnetStatus(carnet, language)
              return <span key={code} className="inline-flex items-center gap-1.5">
                <button type="button" onClick={event => { event.stopPropagation(); onOpenCountry?.(code, country || null) }}
                  title={overlanding} aria-label={`${name}: ${overlanding}`} className={`rounded-sm px-2 py-1 text-sm font-medium hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 ${overlandingBadgeClass(status)}`}>{name}</button>
                {needsCarnetIcon(carnet) && <span title={carnetStatus} aria-label={`${getTranslatedLabel('carnet', language)}: ${carnetStatus}`}>
                  <svg width="19" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true" className="text-gray-700">
                    <rect x="4" y="2" width="16" height="20" rx="1" /><path d="M8 2v20M11 7h6M11 11h6M11 15h4" />
                  </svg>
                </span>}
              </span>
            })}
          </div>
          {tile.mode !== 'shipping' && <span className="shrink-0 text-xs tabular-nums text-gray-600">{tile.length_m === null ? '—' : `${(tile.length_m / 1000).toLocaleString(language, { maximumFractionDigits: 1 })} km`}</span>}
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
