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

const messages: Record<SupportedLanguage, { close: string; unavailable: string }> = {
  en: { close: 'Close trip details', unavailable: 'Trip details could not be loaded.' },
  fr: { close: 'Fermer les détails du voyage', unavailable: 'Impossible de charger les détails du voyage.' },
  de: { close: 'Reisedetails schließen', unavailable: 'Die Reisedetails konnten nicht geladen werden.' },
  es: { close: 'Cerrar detalles del viaje', unavailable: 'No se pudieron cargar los detalles del viaje.' },
  it: { close: 'Chiudi dettagli del viaggio', unavailable: 'Impossibile caricare i dettagli del viaggio.' },
  nl: { close: 'Reisdetails sluiten', unavailable: 'De reisdetails konden niet worden geladen.' },
  ru: { close: 'Закрыть сведения о поездке', unavailable: 'Не удалось загрузить сведения о поездке.' }
}

interface Props {
  route: PlannedRoute
  language: SupportedLanguage
  onClose: () => void
  onOpenCountry: (code: string, country: CountryData | null) => void
  onOpenBorderPost: (post: BorderPostDetail) => void
}

export default function TripDetails({ route, language, onClose, onOpenCountry, onOpenBorderPost }: Props) {
  const [details, setDetails] = useState<{ graph: IndexedGraph; store: RouteGeometryStore | null } | null>(null)
  const [failed, setFailed] = useState(false)
  const labels = planLabels(language)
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
      const data: PlannerGraph = await response.json()
      const graph = indexPlannerGraph(data)
      if (route.segmentIds.some(id => !graph.segments.has(id))) throw new Error('Trip segments do not match the route graph')
      const store = data.geometry_sha256 ? new RouteGeometryStore(urls.geometry, data.geometry_sha256) : null
      if (active) setDetails({ graph, store })
    })().catch(error => {
      if (!active) return
      console.error('Could not load trip details:', error)
      setFailed(true)
    })
    return () => { active = false; controller.abort() }
  }, [route])

  const distance = geometry.trimmed?.distance_m ?? route.distance_m
  return <section aria-labelledby="trip-details-title" className="space-y-4">
    <div className="-mx-4 flex items-center justify-between gap-4 border-b border-gray-200 bg-gray-50 p-4">
      <h2 id="trip-details-title" className="min-w-0 break-words text-2xl font-bold text-gray-900">{route.name || labels.routeName}</h2>
      <button type="button" onClick={onClose} aria-label={text.close} className="shrink-0 rounded-full p-2 transition-colors hover:bg-gray-100">
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
      </button>
    </div>
    <p className="text-sm text-gray-700">{labels.distance}: {distance === undefined ? '—' : `${(distance / 1000).toLocaleString(language, { maximumFractionDigits: 2 })} km`}</p>
    {geometry.error && <p role="alert" className="text-sm text-red-700">{planRoutingLabels(language).geometryUnavailable}</p>}
    {failed ? <p role="alert" className="text-sm text-red-700">{text.unavailable}</p>
      : !details ? <p role="status" className="text-sm text-gray-600">{labels.loading}</p>
        : <PlanRouteContents readOnly route={route} language={language} lengths={geometry.trimmed?.lengths ?? null}
          segmentInfo={id => details.graph.segments.get(id)}
          borderPostForNode={id => details.graph.borderPostNodes?.get(id) || id}
          onOpenCountry={onOpenCountry} onOpenBorderPost={onOpenBorderPost} />}
  </section>
}
