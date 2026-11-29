'use client'

import { useEffect, useState } from 'react'
import type { CountryData } from '../types'
import type { BorderPostDetail } from '../lib/border-post-data'
import type { SupportedLanguage } from '../lib/i18n'
import { indexPlannerGraph, type IndexedGraph, type PlannedRoute, type PlannerGraph } from '../lib/route-planner'
import { RouteGeometryStore } from '../lib/route-geometry'
import { planLabels } from '../lib/plan-i18n'
import { planRoutingLabels } from '../lib/plan-routing-i18n'
import { routeUrls } from '../lib/route-urls'
import { usePlanRouteGeometry } from '../hooks/usePlanRouteGeometry'
import PlanRouteContents from './PlanRouteContents'
import DetailPanelHeader from './DetailPanelHeader'
import { compassLabels } from '../lib/compass-i18n'
import { loadCountryData } from '../lib/data-loader'
import { getTranslatedCountryName } from '../lib/i18n'
import { calculateItineraryBounds } from '../lib/geometry-utils'

const messages: Record<SupportedLanguage, { close: string; unavailable: string; edit: string }> = {
  en: { close: 'Close trip details', unavailable: 'Trip details could not be loaded.', edit: 'Edit route' },
  fr: { close: 'Fermer les détails du voyage', unavailable: 'Impossible de charger les détails du voyage.', edit: 'Modifier l’itinéraire' },
  de: { close: 'Reisedetails schließen', unavailable: 'Die Reisedetails konnten nicht geladen werden.', edit: 'Route bearbeiten' },
  es: { close: 'Cerrar detalles del viaje', unavailable: 'No se pudieron cargar los detalles del viaje.', edit: 'Editar ruta' },
  it: { close: 'Chiudi dettagli del viaggio', unavailable: 'Impossibile caricare i dettagli del viaggio.', edit: 'Modifica percorso' },
  nl: { close: 'Reisdetails sluiten', unavailable: 'De reisdetails konden niet worden geladen.', edit: 'Route bewerken' },
  ru: { close: 'Закрыть сведения о поездке', unavailable: 'Не удалось загрузить сведения о поездке.', edit: 'Редактировать маршрут' }
}

interface Props {
  route: PlannedRoute
  language: SupportedLanguage
  onClose: () => void
  onOpenCountry: (code: string, country: CountryData | null) => void
  onOpenBorderPost: (post: BorderPostDetail) => void
  onPreview?: (bounds: [[number, number], [number, number]]) => void
  onSelectFerry?: (segmentId: string, bounds: [[number, number], [number, number]]) => void
  onEdit?: () => void
}

export default function TripDetails({ route, language, onClose, onOpenCountry, onOpenBorderPost, onPreview, onSelectFerry, onEdit }: Props) {
  const [details, setDetails] = useState<{ graph: IndexedGraph; store: RouteGeometryStore | null; countries: CountryData[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const labels = planLabels(language)
  const compass = compassLabels(language)
  const text = messages[language]
  const geometry = usePlanRouteGeometry(!!details?.store, !!details, route, details?.graph || null, details?.store || null)
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setDetails(null)
    setFailed(false)
    const urls = routeUrls()
    ;(async () => {
      const response = await fetch(urls.graph, { signal: controller.signal })
      if (!response.ok) throw new Error(`Route graph HTTP ${response.status}`)
      const [data, countryData]: [PlannerGraph, Awaited<ReturnType<typeof loadCountryData>>] = await Promise.all([response.json(), loadCountryData()])
      const graph = indexPlannerGraph(data)
      if (route.segmentIds.some(id => !graph.segments.has(id))) throw new Error('Trip segments do not match the route graph')
      const store = data.geometry_sha256 ? new RouteGeometryStore(urls.geometry, data.geometry_sha256) : null
      if (active) setDetails({ graph, store, countries: countryData.countries })
    })().catch(error => {
      if (!active) return
      console.error('Could not load trip details:', error)
      setFailed(true)
    })
    return () => { active = false; controller.abort() }
  }, [route])

  const distance = geometry.trimmed?.distance_m ?? route.distance_m
  const uniqueCountries = details ? new Set(route.segmentIds.flatMap(id => details.graph.segments.get(id)?.countries || [])) : null
  const countryName = (code: string) => {
    const country = details?.countries.find(item => [item.id, item.iso_a3, item.parameters?.adm0_a3].includes(code))
    return country ? getTranslatedCountryName(country, language) : code
  }
  const orderedCountries = details ? route.segmentIds.flatMap(id => details.graph.segments.get(id)?.countries || []) : []
  const subtitle = orderedCountries.length > 0
    ? `${countryName(orderedCountries[0])} → ${countryName(orderedCountries[orderedCountries.length - 1])}` : undefined
  const ferryCrossings = details ? route.segmentIds.filter((id, index) => {
    const segment = details.graph.segments.get(id)
    const previous = details.graph.segments.get(route.segmentIds[index - 1])
    return segment?.mode === 'ferry' && (previous?.mode !== 'ferry' || previous.name !== segment.name)
  }).length : null
  const previewCoordinates = route.displayGeometry?.features.map(feature => feature.geometry.type === 'LineString' ? feature.geometry.coordinates : [feature.geometry.coordinates])
    ?? (details && route.segmentIds.map(id => {
      const segment = details.graph.segments.get(id)
      return [segment?.start_coordinate, segment?.end_coordinate].filter((coordinate): coordinate is [number, number] => coordinate !== undefined)
    }))
  const previewBounds = previewCoordinates && calculateItineraryBounds({
    type: 'MultiLineString',
    coordinates: previewCoordinates
  })
  const selectFerry = async (segmentId: string) => {
    if (!details) return
    const segment = details.graph.segments.get(segmentId)
    if (!segment) throw new Error(`Ferry segment ${segmentId} is unavailable`)
    const coordinates = details.store ? (await details.store.get(segment)).coordinates
      : [segment.start_coordinate, segment.end_coordinate].filter((coordinate): coordinate is [number, number] => coordinate !== undefined)
    const bounds = calculateItineraryBounds({ type: 'LineString', coordinates })
    if (!bounds) throw new Error(`Ferry segment ${segmentId} has no geometry`)
    onSelectFerry?.(segmentId, bounds)
  }

  return <section aria-label={compass.tripDetails} className="compass-trip-details">
    <DetailPanelHeader
      title={route.name || labels.routeName}
      parentCategory={labels.savedRoutes}
      category={compass.tripDetails}
      subtitle={subtitle}
      language={language}
      onClose={onClose}
      titleAction={onEdit && <button type="button" onClick={onEdit} aria-label={text.edit} title={text.edit} className="compass-iconbutton shrink-0">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      </button>}
    />
    <div className="compass-stats">
      <div className="compass-stat">
        <strong>
          {distance === undefined ? '—' : <>
            {(distance / 1000).toLocaleString(language, { maximumFractionDigits: 1 })} <small style={{ fontSize: 12 }}>km</small>
          </>}
        </strong>
        <span>{compass.totalDistance}</span>
      </div>
      <div className="compass-stat">
        <strong>{uniqueCountries ? uniqueCountries.size : '—'}</strong>
        <span>{compass.countries}</span>
      </div>
      <div className="compass-stat">
        <strong>{ferryCrossings ?? '—'}</strong>
        <span>{ferryCrossings === 1 ? compass.ferryCrossing : compass.ferryCrossings}</span>
      </div>
    </div>
    <div className="compass-tabs">
      <span className="active">{compass.segmentsCrossings}</span>
      <button
        type="button"
        disabled={!previewBounds || !onPreview}
        onClick={() => { if (previewBounds && onPreview) onPreview(previewBounds) }}
      >
        {compass.tripOverview}
      </button>
    </div>
    <div className="compass-between">
      <span className="compass-sectionlabel">{compass.journeyBreakdown}</span>
      <span className="compass-pill compass-pill-neutral">{compass.readOnly}</span>
    </div>
    {geometry.error && <p role="alert" className="mt-2 text-sm text-red-700">{planRoutingLabels(language).geometryUnavailable}</p>}
    {failed ? <p role="alert" className="mt-2 text-sm text-red-700">{text.unavailable}</p>
      : !details ? <p role="status" className="mt-2 text-sm text-gray-600">{labels.loading}</p>
        : <PlanRouteContents readOnly route={route} language={language} lengths={geometry.trimmed?.lengths ?? null}
          segmentInfo={id => details.graph.segments.get(id)}
          borderPostForNode={id => details.graph.borderPostNodes?.get(id) || id}
          onOpenCountry={onOpenCountry} onOpenBorderPost={onOpenBorderPost}
          onSelectFerry={segmentId => {
            void selectFerry(segmentId).catch(error => console.error('Could not focus ferry segment:', error))
          }} />}
    <div className="compass-panelbottom">
      <span aria-hidden="true">ⓘ</span> &nbsp; {compass.readOnlyHint}
    </div>
  </section>
}
