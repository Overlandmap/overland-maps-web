'use client'

import { useState, useCallback, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { CountryData, BorderData } from '../types'
import { loadCountryData, getBorderById, getZoneById } from '../lib/data-loader'
import { getBorderPostById, type BorderPostDetail } from '../lib/border-post-data'
import { useLanguage } from '../contexts/LanguageContext'
import { ColorSchemeProvider, useColorScheme } from '../contexts/ColorSchemeContext'
import SimpleMapContainer from './SimpleMapContainer'
import DetailSidebar from './DetailSidebar'
import DisclaimerPopup from './DisclaimerPopup'
import ColorSchemeOnboardingTooltip from './ColorSchemeOnboardingTooltip'
import NavigationBar from './NavigationBar'
import { generateEntityUrl } from '../lib/url-utils'
import { useRoutePlanner } from '../hooks/useRoutePlanner'
import { planLabels } from '../lib/plan-i18n'
import { tripShareParams, tripShareUrl, type TripShareParams } from '../lib/trip-share'
import { loadTransportSegment, type TransportMode } from '../lib/transport-segment'
import type { PlannedRoute } from '../lib/route-planner'
import PlanRouteContents, { PlanRouteSummary } from './PlanRouteContents'
import { PlanTools, CountryRoutingPrompt } from './PlanTools'
import { planRoutingLabels } from '../lib/plan-routing-i18n'
import AppStoreButtons from './AppStoreButtons'
import TripDetails from './TripDetails'

interface SelectedFeature {
  type: 'country' | 'border' | 'border-post' | 'zone' | 'itinerary' | 'ferry' | 'shipping'
  id: string
  data: CountryData | BorderData | any | null
  feature: any
}

interface AppState {
  isLoading: boolean
  error?: string
}

interface WorldMapAppProps {
  initialCountry?: string
  initialBorder?: string
  initialBorderPost?: string
  initialBorderPostData?: any
  initialZone?: string
  initialItinerary?: string
  /** A trip opened from a shared link: it is created and calculated as a new trip. */
  initialTrip?: TripShareParams
  /** A ferry or shipping segment opened from its own link. */
  initialTransport?: { mode: TransportMode; id: string }
}

function WorldMapAppInner({ initialCountry, initialBorder, initialBorderPost, initialBorderPostData, initialZone, initialItinerary, initialTrip, initialTransport }: WorldMapAppProps = {}) {
  const { language } = useLanguage()
  const { colorScheme, setColorScheme } = useColorScheme()
  const router = useRouter()
  const [selectedFeature, setSelectedFeature] = useState<SelectedFeature | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [appState, setAppState] = useState<AppState>({ isLoading: true })
  const [mapInteractions, setMapInteractions] = useState<any>(null)
  const [isHandlingPopState, setIsHandlingPopState] = useState(false)
  const [hasHandledInitialSelection, setHasHandledInitialSelection] = useState(false)
  const [showDisclaimer, setShowDisclaimer] = useState(false)
  const [showOnboardingTooltip, setShowOnboardingTooltip] = useState(false)
  const [planMode, setPlanMode] = useState(false)
  const [showSavedRoutes, setShowSavedRoutes] = useState(true)
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null)
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null)
  const [collapsedRoutes, setCollapsedRoutes] = useState<Set<string>>(() => new Set())
  const [planDetailsOpen, setPlanDetailsOpen] = useState(false)
  const previousScheme = useRef(colorScheme)
  const planner = useRoutePlanner(planMode, language)
  const selectedTrip = planner.routes.find(route => route.id === selectedTripId) || null
  useEffect(() => {
    if (!selectedTripId) return
    if (selectedFeature) setSelectedTripId(null)
    else if (planMode || !showSavedRoutes) {
      setSelectedTripId(null)
      setSidebarOpen(false)
    }
  }, [selectedFeature, selectedTripId, planMode, showSavedRoutes])
  const [planSelectedSegments, setPlanSelectedSegments] = useState<string[]>([])
  useEffect(() => { setPlanSelectedSegments([]) }, [planner.activeId, planner.activeRoute?.segmentIds, planMode])
  const planText = planLabels(language)
  const togglePlanMode = useCallback(() => {
    setPlanDetailsOpen(false)
    if (planMode) {
      setColorScheme(previousScheme.current)
      setPlanMode(false)
    } else {
      previousScheme.current = colorScheme
      setColorScheme('overlanding')
      setPlanMode(true)
    }
  }, [planMode, colorScheme, setColorScheme])
  // Open a shared trip once: switch to planning, import it, then drop the query so a reload does not import it again.
  const tripImportStarted = useRef(false)
  useEffect(() => {
    if (!initialTrip || tripImportStarted.current) return
    tripImportStarted.current = true
    if (!planMode) togglePlanMode()
    planner.importTrip(initialTrip)
    const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
    window.history.replaceState(null, '', `${basePath}/`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTrip])
  const [shareNotice, setShareNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!shareNotice) return
    const timer = window.setTimeout(() => setShareNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [shareNotice])
  // Share a trip as a link: the system share sheet when available, otherwise the link is copied.
  const shareTrip = useCallback(async (route: PlannedRoute) => {
    const params = tripShareParams(route)
    if (!params) return
    const url = tripShareUrl(params)
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title: params.name || 'Overland Map', url }); return }
      catch (error) { if ((error as Error)?.name === 'AbortError') return }
    }
    try { await navigator.clipboard.writeText(url); setShareNotice(planText.shareCopied) }
    catch { setShareNotice(url) }
  }, [planText.shareCopied])
  // Open a saved trip for editing: select it, then switch to Planning mode.
  const editTrip = useCallback((id: string) => {
    planner.selectRoute(id)
    setCollapsedRoutes(previous => {
      if (!previous.has(id)) return previous
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    if (!planMode) togglePlanMode()
  }, [planner, planMode, togglePlanMode])


  // Check if disclaimer has been shown before
  useEffect(() => {
    const disclaimerShown = localStorage.getItem('disclaimer-accepted')
    if (!disclaimerShown) {
      setShowDisclaimer(true)
    }
  }, [])

  // Check if onboarding tooltip has been shown before (only on mobile)
  useEffect(() => {
    const onboardingShown = localStorage.getItem('onboarding-tooltip-shown')
    const isMobile = window.innerWidth < 768
    
    if (!onboardingShown && isMobile) {
      // Show tooltip after disclaimer is accepted and sidebar is closed (with a small delay)
      const timer = setTimeout(() => {
        if (!showDisclaimer && !sidebarOpen) {
          setShowOnboardingTooltip(true)
        }
      }, 500)
      
      return () => clearTimeout(timer)
    }
  }, [showDisclaimer, sidebarOpen])

  // Hide tooltip when sidebar opens
  useEffect(() => {
    if (sidebarOpen && showOnboardingTooltip) {
      setShowOnboardingTooltip(false)
    }
  }, [sidebarOpen, showOnboardingTooltip])

  // Handle disclaimer acceptance
  const handleDisclaimerAccept = useCallback(() => {
    localStorage.setItem('disclaimer-accepted', 'true')
    setShowDisclaimer(false)
  }, [])

  // Handle onboarding tooltip close
  const handleOnboardingTooltipClose = useCallback(() => {
    localStorage.setItem('onboarding-tooltip-shown', 'true')
    setShowOnboardingTooltip(false)
  }, [])

  /**
   * Initialize the application
   */
  const initializeApp = useCallback(async () => {
    try {
      setAppState({ isLoading: true })
      
      // Pre-load country data for faster lookups
      await loadCountryData()
      
      setAppState({ isLoading: false })

    } catch (error) {
      console.error('❌ Failed to initialize app:', error)
      setAppState({ 
        isLoading: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      })
    }
  }, [])

  /**
   * Handle country clicks
   */
  const handleCountryClick = useCallback(async (iso3: string, countryData: CountryData | null, feature: any) => {

    
    if (iso3) {
      // Update URL without navigation (unless handling popstate)
      if (!isHandlingPopState) {
        window.history.pushState({ type: 'country', id: iso3 }, '', generateEntityUrl('country', iso3))
      }
      
      // Load country data if not provided
      let data = countryData
      if (!data) {
        try {
          const { countries } = await loadCountryData()
          data = countries.find(c => 
            c.id === iso3 || 
            c.iso_a3 === iso3 ||
            c.parameters?.iso_a3 === iso3 ||
            c.parameters?.adm0_a3 === iso3
          ) || null
        } catch (error) {
          console.error('Failed to load country data:', error)
        }
      }
      
      // Show detail sidebar
      setSelectedFeature({
        type: 'country',
        id: iso3,
        data: data,
        feature: feature
      })
      setSidebarOpen(true)
    }
  }, [isHandlingPopState])

  /**
   * Handle border clicks
   */
  const handleBorderClick = useCallback(async (borderId: string, borderData: BorderData | null, feature: any) => {

    
    if (borderId) {
      // Update URL without navigation (unless handling popstate)
      if (!isHandlingPopState) {
        window.history.pushState({ type: 'border', id: borderId }, '', generateEntityUrl('border', borderId))
      }
      
      // Load complete border data if needed
      let completeData = borderData
      if (!borderData || !borderData.id) {
        try {
          completeData = await getBorderById(borderId)
        } catch (error) {
          console.warn('Failed to load complete border data:', error)
        }
      }
      
      // Show detail sidebar
      setSelectedFeature({
        type: 'border',
        id: borderId,
        data: completeData,
        feature: feature
      })
      setSidebarOpen(true)
    }
  }, [isHandlingPopState])

  /**
   * Handle border post clicks
   */
  const handleBorderPostClick = useCallback(async (borderPostId: string, borderPostData: any | null, feature: any) => {

    
    if (borderPostId) {
      // Update URL without navigation (unless handling popstate)
      if (!isHandlingPopState) {
        window.history.pushState({ type: 'border-post', id: borderPostId }, '', generateEntityUrl('border_post', borderPostId))
      }
      
      // Load border post data from JSON file
      const jsonData = await getBorderPostById(borderPostId)
      
      // Merge data: JSON file (with translations) takes priority over GeoJSON feature properties
      const featureProps = feature?.properties || {}
      const completeData = {
        ...featureProps,
        ...(jsonData || {}),
        id: borderPostId,
        geometry: feature?.geometry,
        coordinates: jsonData?.coordinates || (feature?.geometry?.type === 'Point' ? feature.geometry.coordinates : null),
      }
      
      // Show detail sidebar
      setSelectedFeature({
        type: 'border-post',
        id: borderPostId,
        data: completeData,
        feature: feature
      })
      setSidebarOpen(true)
    }
  }, [isHandlingPopState])

  /** Open a ferry or shipping segment in its viewer. With updateUrl the address becomes /ferry/<id> or /shipping/<id>. */
  const openTransportSegment = useCallback(async (segmentId: string, mode: TransportMode, options: { updateUrl: boolean }) => {
    const segment = await loadTransportSegment(segmentId).catch(error => {
      console.error('Could not load segment details:', error)
      return null
    })
    if (!segment) return
    if (options.updateUrl && !isHandlingPopState) {
      window.history.pushState({ type: mode, id: segmentId }, '', generateEntityUrl(mode, segmentId))
    }
    setSelectedFeature({ type: mode, id: segmentId, data: segment, feature: null })
    setSidebarOpen(true)
  }, [isHandlingPopState])
  // A ferry or shipping page opens its segment once, keeping the URL it was opened with.
  const transportOpened = useRef(false)
  useEffect(() => {
    if (!initialTransport || transportOpened.current) return
    transportOpened.current = true
    void openTransportSegment(initialTransport.id, initialTransport.mode, { updateUrl: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTransport])
  const openPlannedCountry = useCallback((code: string, country: CountryData | null) => {
    setPlanDetailsOpen(true)
    void handleCountryClick(code, country, null)
  }, [handleCountryClick])

  const openPlannedBorderPost = useCallback((post: BorderPostDetail) => {
    setPlanDetailsOpen(true)
    const location = typeof post.location === 'object' ? post.location : undefined
    const coordinates = post.coordinates || (location && Number.isFinite(location._longitude) && Number.isFinite(location._latitude)
      ? [location._longitude, location._latitude] : undefined)
    const feature = { type: 'Feature', properties: post, geometry: coordinates ? { type: 'Point', coordinates } : null }
    void handleBorderPostClick(post.id, post, feature)
  }, [handleBorderPostClick])

  /**
   * Handle zone clicks
   */
  const handleZoneClick = useCallback(async (zoneId: string, zoneData: any | null, feature: any) => {

    
    if (zoneId) {
      // Update URL without navigation (unless handling popstate)
      if (!isHandlingPopState) {
        window.history.pushState({ type: 'zone', id: zoneId }, '', generateEntityUrl('zone', zoneId))
      }
      
      // Load zone data if not provided
      let data = zoneData
      if (!data) {
        try {
          data = await getZoneById(zoneId)
        } catch (error) {
          console.error('Failed to load zone data:', error)
        }
      }
      
      // Merge feature properties with loaded data
      // Start with loaded data and its properties
      const baseData = {
        ...data,
        ...data?.properties
      }
      
      // Build complete data with proper fallbacks
      const completeData = {
        ...baseData,
        id: zoneId,
        name: feature?.properties?.name || baseData?.name || 'Unnamed Zone',
        type: feature?.properties?.type ?? baseData?.type ?? 0,
        comment: feature?.properties?.comment || baseData?.comment, // Preserve comment from loaded data
        country: feature?.properties?.country || baseData?.country,
        description: feature?.properties?.description || baseData?.description,
        geometry: feature?.geometry
      }
      

      
      // Highlight the zone on the map
      if (mapInteractions?.highlightZone) {

        mapInteractions.highlightZone(zoneId)
      } else {
        console.warn('⚠️ highlightZone function not available in mapInteractions')
      }
      
      // Show detail sidebar
      setSelectedFeature({
        type: 'zone',
        id: zoneId,
        data: completeData,
        feature: feature
      })
      setSidebarOpen(true)
    }
  }, [isHandlingPopState])

  /**
   * Handle itinerary clicks
   */
  const handleItineraryClick = useCallback(async (itineraryId: string, itineraryData: any | null, feature: any) => {

    
    if (itineraryId) {
      // Set color scheme to 'itineraries' before highlighting

      setColorScheme('itineraries')
      
      // Update URL without navigation (unless handling popstate)
      if (!isHandlingPopState) {
        window.history.pushState({ type: 'itinerary', id: itineraryId }, '', generateEntityUrl('itinerary', itineraryId))
      }
      
      // Always load complete itinerary data from the JSON file
      // This ensures we have all properties including description, highlights, translatedDesc, translatedHighlights
      let completeData = null
      try {
        const { getItineraryById, getTrackPackById } = await import('../lib/data-loader')
        completeData = await getItineraryById(itineraryId)
        
        // If we have complete data and a trackPackId, fetch the track pack name
        if (completeData && completeData.trackPackId) {
          try {
            const trackPack = await getTrackPackById(completeData.trackPackId)
            if (trackPack) {
              completeData.trackPackName = trackPack.name
            }
          } catch (trackPackError) {
            console.warn('⚠️ Failed to load track pack name:', trackPackError)
          }
        }
      } catch (error) {
        console.error('❌ Failed to load complete itinerary data:', error)
      }
      
      // If we couldn't load from JSON, fall back to provided data or feature properties
      if (!completeData) {
        completeData = {
          id: itineraryId,
          name: itineraryData?.name || feature?.properties?.name || 'Unnamed Itinerary',
          lengthKM: itineraryData?.lengthKM || feature?.properties?.lengthKM,
          lengthDays: itineraryData?.lengthDays || feature?.properties?.lengthDays,
          titlePhotoUrl: itineraryData?.titlePhotoUrl || feature?.properties?.titlePhotoUrl,
          itineraryId: itineraryData?.itineraryId || feature?.properties?.itineraryId || itineraryId,
          description: itineraryData?.description || feature?.properties?.description,
          highlights: itineraryData?.highlights || feature?.properties?.highlights,
          translatedDesc: itineraryData?.translatedDesc || feature?.properties?.translatedDesc,
          translatedHighlights: itineraryData?.translatedHighlights || feature?.properties?.translatedHighlights,
          difficulty: itineraryData?.difficulty || feature?.properties?.difficulty,
          trackPackId: itineraryData?.trackPackId || feature?.properties?.trackPackId,
          geometry: feature?.geometry,
          ...itineraryData,
          ...feature?.properties
        }
        
        // Try to fetch track pack name even in fallback case
        if (completeData.trackPackId) {
          try {
            const { getTrackPackById } = await import('../lib/data-loader')
            const trackPack = await getTrackPackById(completeData.trackPackId)
            if (trackPack) {
              completeData.trackPackName = trackPack.name
            }
          } catch (trackPackError) {
            console.warn('⚠️ Failed to load track pack name in fallback:', trackPackError)
          }
        }
      } else {
        // Merge geometry from feature if available
        completeData = {
          ...completeData,
          geometry: feature?.geometry || completeData.geometry
        }
      }
      
      // Highlight the itinerary on the map (after color scheme change)
      // Use a small delay to ensure color scheme change is applied first
      setTimeout(() => {
        if (mapInteractions?.highlightItinerary) {

          mapInteractions.highlightItinerary(itineraryId)
        } else {
          console.warn('⚠️ highlightItinerary function not available in mapInteractions')
        }
      }, 100)
      
      // Create feature object with complete data
      const featureObject = {
        properties: completeData,
        geometry: completeData.geometry || null
      }
      
      // Show detail sidebar
      setSelectedFeature({
        type: 'itinerary',
        id: itineraryId,
        data: completeData,
        feature: featureObject
      })
      setSidebarOpen(true)
    }
  }, [isHandlingPopState, setColorScheme, mapInteractions])

  /**
   * Handle selection clear
   */
  const handleSelectionClear = useCallback(() => {

    setSelectedTripId(null)
    setSelectedFeature(null)
    setSidebarOpen(false)
  }, [])

  /**
   * Handle sidebar close
   */
  const handleSidebarClose = useCallback(() => {
    setSelectedTripId(null)
    setSidebarOpen(false)
    setPlanDetailsOpen(false)
    // Clear selected feature state
    setSelectedFeature(null)
    // Update URL to home (unless handling popstate)
    if (!isHandlingPopState) {
      const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
      const homePath = basePath || '/'
      window.history.pushState({ type: 'home' }, '', homePath)
    }
    // Clear map selection
    if (mapInteractions?.clearSelection) {
      mapInteractions.clearSelection()
    }
  }, [mapInteractions, isHandlingPopState])

  const handleSavedRouteClick = useCallback((id: string) => {
    if (planMode) {
      if (editingRouteId && editingRouteId !== id) planner.finishRename()
      setEditingRouteId(null)
      planner.selectRoute(id)
      setCollapsedRoutes(previous => { const next = new Set(previous); next.delete(id); return next })
      return
    }
    setSelectedFeature(null)
    setSelectedTripId(id)
    setSidebarOpen(true)
    const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
    window.history.pushState({ type: 'home' }, '', basePath || '/')
  }, [editingRouteId, planMode, planner])

  /**
   * Handle country selection from sidebar
   */
  const handleCountrySelection = useCallback(async (countryCode: string) => {
    console.log('🔍 handleCountrySelection called with:', countryCode)
    
    try {
      const { countries } = await loadCountryData()
      const country = countries.find(c => 
        c.id === countryCode || 
        c.iso_a3 === countryCode ||
        c.parameters?.iso_a3 === countryCode ||
        c.parameters?.adm0_a3 === countryCode
      )
      
      if (country) {
        // Call handleCountryClick to show the country details in the sidebar
        await handleCountryClick(countryCode, country, null)
      } else {
        console.warn('⚠️ Country not found:', countryCode)
      }
    } catch (error) {
      console.error('Failed to select country:', error)
    }
  }, [handleCountryClick])

  /**
   * Handle border post zoom
   */
  const handleBorderPostZoom = useCallback(async (location: { lng: number, lat: number }) => {

    
    try {
      if (mapInteractions?.zoomToLocation) {
        await mapInteractions.zoomToLocation(location.lng, location.lat, 10)

      } else {
        console.warn('⚠️ zoomToLocation not available in map interactions')
      }
    } catch (error) {
      console.error('Failed to zoom to border post:', error)
    }
  }, [mapInteractions])

  /**
   * Handle itinerary zoom
   */
  const handleItineraryZoom = useCallback(async (bounds: [[number, number], [number, number]]) => {

    
    try {
      if (mapInteractions?.fitBounds) {
        await mapInteractions.fitBounds(bounds)

      } else {
        console.warn('⚠️ fitBounds not available in map interactions')
      }
    } catch (error) {
      console.error('❌ Failed to zoom to itinerary bounds:', error)
    }
  }, [mapInteractions])

  /**
   * Handle map ready callback
   */
  const handleMapReady = useCallback((interactions: any) => {

    setMapInteractions(interactions)
  }, [])

  const focusFerry = useCallback((segmentId: string, bounds: [[number, number], [number, number]]) => {
    if (!mapInteractions?.highlightSegment || !mapInteractions?.fitBounds) {
      console.warn('⚠️ Segment highlight or map zoom is not available')
      return
    }
    mapInteractions.highlightSegment(segmentId)
    mapInteractions.fitBounds(bounds)
  }, [mapInteractions])

  /**
   * Handle retry after error
   */
  const handleRetry = useCallback(() => {
    initializeApp()
  }, [initializeApp])

  // Update page title based on selected feature
  useEffect(() => {
    if (!selectedFeature) {
      document.title = 'Overland Map'
      return
    }

    const getName = () => {
      if (selectedFeature.type === 'country') {
        const countryData = selectedFeature.data as CountryData
        return countryData?.name || countryData?.parameters?.name || selectedFeature.id
      } else if (selectedFeature.type === 'border') {
        const borderData = selectedFeature.data as any
        return borderData?.name || `Border ${selectedFeature.id}`
      } else if (selectedFeature.type === 'border-post') {
        const borderPostData = selectedFeature.data as any
        return borderPostData?.name || `Border Post ${selectedFeature.id}`
      } else if (selectedFeature.type === 'ferry' || selectedFeature.type === 'shipping') {
        return (selectedFeature.data as any)?.name || selectedFeature.id
      }
      return 'Overland Map'
    }

    const name = getName()
    document.title = `${name} - Overland Map`
  }, [selectedFeature])

  // Handle browser back/forward buttons
  useEffect(() => {
    const handlePopState = async () => {
      setSelectedTripId(null)
      const path = window.location.pathname

      
      // Set flag to prevent pushState in handlers
      setIsHandlingPopState(true)
      
      // Get base path from environment
      const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
      const homePath = basePath || '/'
      
      // Check if we're at the home path (with or without base path)
      if (path === homePath || path === '/' || path === basePath + '/') {
        // Back to home - close sidebar and clear selection
        setSidebarOpen(false)
        setSelectedFeature(null)
        document.title = ''
        setIsHandlingPopState(false)
        return
      }

      // Remove base path from the pathname for matching
      const pathWithoutBase = basePath ? path.replace(basePath, '') : path
      
      // Parse the URL to determine what to load
      const countryMatch = pathWithoutBase.match(/^\/country\/([^\/]+)/)
      const borderMatch = pathWithoutBase.match(/^\/border\/([^\/]+)/)
      const borderPostMatch = pathWithoutBase.match(/^\/border_post\/([^\/]+)/)
      const zoneMatch = pathWithoutBase.match(/^\/zone\/([^\/]+)/)
      const itineraryMatch = pathWithoutBase.match(/^\/itinerary\/([^\/]+)/)

      if (countryMatch) {
        const countryCode = countryMatch[1]

        await handleCountryClick(countryCode, null, null)
      } else if (borderMatch) {
        const borderId = borderMatch[1]

        await handleBorderClick(borderId, null, null)
      } else if (borderPostMatch) {
        const borderPostId = borderPostMatch[1]

        await handleBorderPostClick(borderPostId, null, null)
      } else if (zoneMatch) {
        const zoneId = zoneMatch[1]

        await handleZoneClick(zoneId, null, null)
      } else if (itineraryMatch) {
        const itineraryId = itineraryMatch[1]

        await handleItineraryClick(itineraryId, null, null)
      }
      
      // Reset flag after handling
      setIsHandlingPopState(false)
    }

    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [handleCountryClick, handleBorderClick, handleBorderPostClick, handleZoneClick, handleItineraryClick])

  // Initialize app on mount
  useEffect(() => {
    initializeApp()
  }, [initializeApp])

  // Handle initial country selection from URL
  useEffect(() => {
    if (initialCountry && !hasHandledInitialSelection) {

      handleCountryClick(initialCountry, null, null)
      setHasHandledInitialSelection(true)
    }
  }, [initialCountry, hasHandledInitialSelection, handleCountryClick])

  // Handle initial border selection from URL
  useEffect(() => {
    if (initialBorder && !hasHandledInitialSelection) {

      handleBorderClick(initialBorder, null, null)
      setHasHandledInitialSelection(true)
    }
  }, [initialBorder, hasHandledInitialSelection, handleBorderClick])

  // Handle initial border post selection from URL
  useEffect(() => {
    const loadInitialBorderPost = async () => {
      if (initialBorderPost && !hasHandledInitialSelection) {

        setHasHandledInitialSelection(true)
        
        // If we have pre-loaded data with a name, use it
        if (initialBorderPostData && initialBorderPostData.name) {
          const feature = {
            properties: {
              id: initialBorderPostData.id,
              name: initialBorderPostData.name,
              is_open: initialBorderPostData.is_open,
              comment: initialBorderPostData.comment,
              countries: initialBorderPostData.countries,
              location: initialBorderPostData.location,
              coordinates: initialBorderPostData.coordinates
            },
            geometry: initialBorderPostData.geometry || {
              type: 'Point',
              coordinates: initialBorderPostData.coordinates
            }
          }
          
          const completeData = {
            ...initialBorderPostData,
            geometry: feature.geometry,
            coordinates: initialBorderPostData.coordinates
          }
          
          setSelectedFeature({
            type: 'border-post',
            id: initialBorderPost,
            data: completeData,
            feature: feature
          })
          setSidebarOpen(true)
        } else {
          // Fetch from API if no pre-loaded data
          // Note: This only works with a dynamic server, not static export
          try {
            const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
            const response = await fetch(`${basePath}/api/border-posts`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids: [initialBorderPost] })
            })
            
            if (response.ok) {
              const data = await response.json()
              if (data.borderPosts && data.borderPosts.length > 0) {
                const borderPost = data.borderPosts[0]
                
                const coordinates = borderPost.location?._longitude && borderPost.location?._latitude
                  ? [borderPost.location._longitude, borderPost.location._latitude]
                  : null
                
                const feature = {
                  properties: {
                    id: borderPost.id,
                    name: borderPost.name,
                    is_open: borderPost.is_open,
                    comment: borderPost.comment,
                    countries: borderPost.countries,
                    coordinates: coordinates
                  },
                  geometry: {
                    type: 'Point',
                    coordinates: coordinates
                  }
                }
                
                const completeData = {
                  id: borderPost.id,
                  name: borderPost.name || 'Unnamed Border Post',
                  is_open: borderPost.is_open ?? -1,
                  comment: borderPost.comment,
                  countries: borderPost.countries,
                  location: borderPost.location,
                  geometry: feature.geometry,
                  coordinates: coordinates
                }
                
                setSelectedFeature({
                  type: 'border-post',
                  id: initialBorderPost,
                  data: completeData,
                  feature: feature
                })
                setSidebarOpen(true)
              }
            }
          } catch (error) {
            console.error('Failed to fetch border post:', error)
          }
        }
      }
    }
    
    loadInitialBorderPost()
  }, [initialBorderPost, initialBorderPostData, hasHandledInitialSelection])

  // Handle initial zone selection from URL
  useEffect(() => {
    if (initialZone && !hasHandledInitialSelection) {

      handleZoneClick(initialZone, null, null)
      setHasHandledInitialSelection(true)
    }
  }, [initialZone, hasHandledInitialSelection, handleZoneClick])

  // Handle initial itinerary selection from URL
  useEffect(() => {
    if (initialItinerary && !hasHandledInitialSelection) {
      // Set color scheme to 'itineraries' for initial selection
      setColorScheme('itineraries')
      handleItineraryClick(initialItinerary, null, null)
      setHasHandledInitialSelection(true)
    }
  }, [initialItinerary, hasHandledInitialSelection, handleItineraryClick, setColorScheme])

  if (appState.isLoading) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-100">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <div className="text-gray-700">Loading Overlanding Maps...</div>
        </div>
      </div>
    )
  }

  if (appState.error) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-100">
        <div className="text-center p-8">
          <div className="text-red-600 text-xl mb-4">⚠️ Error</div>
          <div className="text-gray-700 mb-4">{appState.error}</div>
          <button 
            onClick={handleRetry}
            className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="relative h-screen overflow-hidden">
      {/* Navigation Bar */}
      <NavigationBar planMode={planMode} onTogglePlanMode={togglePlanMode}
        showSavedRoutes={showSavedRoutes} onToggleSavedRoutes={() => setShowSavedRoutes(visible => !visible)} />
      {planMode && <PlanTools language={language} canUndo={planner.canUndo} onUndo={planner.undo}
        restrictions={planner.restrictions} onChange={planner.changeRestrictions} />}
      {planMode && planner.blockedRequest && <CountryRoutingPrompt reason={planner.blockedRequest.reason}
        language={language} onAllow={planner.confirmBlockedCountry} onDismiss={planner.dismissBlockedCountry} />}

      {/* Map Container - full screen, nav bar overlays on top */}
      <div className="h-full">
        <SimpleMapContainer
          className="w-full h-full"
          planMode={planMode}
          savedRoutes={planner.routes}
          showSavedRoutes={showSavedRoutes}
          onSavedRouteClick={handleSavedRouteClick}
          onTransportSegmentClick={(segmentId, mode) => { void openTransportSegment(segmentId, mode, { updateUrl: true }) }}
          planRoute={planner.activeRoute}
          planTrimmed={planner.trimmedRoute}
          planGeometryError={planner.geometryError}
          planHideRoute={planner.policyConflict}
          planSelectedSegments={planSelectedSegments}
          planReady={planner.ready}
          onPlanEdit={planner.editWaypoint}
          onPlanRemoveWaypoint={planner.removeWaypoint}
          onPlanCancelPreview={planner.cancelPreview}
          onCountryClick={handleCountryClick}
          onBorderClick={handleBorderClick}
          onBorderPostClick={handleBorderPostClick}
          onZoneClick={handleZoneClick}
          onItineraryClick={handleItineraryClick}
          onSelectionClear={handleSelectionClear}
          onMapReady={handleMapReady}
          selectedCountryId={selectedFeature?.type === 'country' ? selectedFeature.id : null}
          selectedBorderId={selectedFeature?.type === 'border' ? selectedFeature.id : null}
          selectedBorderPostId={selectedFeature?.type === 'border-post' ? selectedFeature.id : null}
          selectedZoneId={selectedFeature?.type === 'zone' ? selectedFeature.id : null}
          selectedItineraryId={selectedFeature?.type === 'itinerary' ? selectedFeature.id : null}
        />
      </div>

      {planMode && (
        <aside aria-label={planText.routes} className="compass-planner">
          <div className="compass-planner-header">
            <h2>{planText.routes}</h2>
            <button type="button" onClick={planner.newRoute} className="compass-primary">{planText.newRoute}</button>
          </div>
          <p className="compass-planner-hint">{planText.hint}</p>
          {shareNotice && <p role="status" className="mb-2 break-all text-sm text-gray-700">{shareNotice}</p>}
          <div className="compass-planner-promo">
            <p className="mb-2 text-xs text-slate-600">{planText.installMessage}</p>
            <AppStoreButtons size="small" />
          </div>
          {!planner.ready && !planner.error && <p className="mt-3 text-sm">{planText.loading}</p>}
          {planner.geometryLoading && <p role="status" className="mt-3 text-sm text-gray-600">{planRoutingLabels(language).geometryLoading}</p>}
          {planner.geometryError && <p role="alert" className="mt-3 text-sm text-red-700">{planRoutingLabels(language).geometryUnavailable}</p>}
          <p role="note" className="compass-planner-warning">{planText.estimateWarning}</p>
          {planner.error && <p role="alert" className="mt-3 text-sm text-red-700">{planner.error}</p>}
          {planner.policyConflict && <p role="status" className="mt-3 text-sm text-amber-800">{planRoutingLabels(language).conflict}</p>}
          {!planner.saved && <p role="status" className="mt-3 text-sm text-red-700">{planText.unsaved}</p>}
          {planner.routes.length === 0 && <p className="mt-4 text-sm text-gray-500">{planText.empty}</p>}
          <ul className="compass-planner-routes">
            {planner.routes.map(route => (
              <li key={route.id} onClick={event => {
                if ((event.target as Element).closest('button, input, label')) return
                if (editingRouteId && editingRouteId !== route.id) { planner.finishRename(); setEditingRouteId(null) }
                planner.selectRoute(route.id)
                setCollapsedRoutes(previous => { const next = new Set(previous); next.delete(route.id); return next })
              }} className={`compass-planner-route-card ${route.id === planner.activeId ? 'compass-planner-route-active' : ''}`}>
                <div className="flex items-center gap-1">
                  <button type="button" aria-expanded={route.id === planner.activeId && !collapsedRoutes.has(route.id)}
                    aria-label={`${route.id === planner.activeId && !collapsedRoutes.has(route.id) ? planText.collapseRoute : planText.expandRoute}: ${route.name || planText.routeName}`}
                    onClick={() => {
                      if (editingRouteId && editingRouteId !== route.id) { planner.finishRename(); setEditingRouteId(null) }
                      if (route.id !== planner.activeId) {
                        planner.selectRoute(route.id)
                        setCollapsedRoutes(previous => { const next = new Set(previous); next.delete(route.id); return next })
                      } else setCollapsedRoutes(previous => { const next = new Set(previous); if (next.has(route.id)) next.delete(route.id); else next.add(route.id); return next })
                    }} className="rounded p-1 text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d={route.id === planner.activeId && !collapsedRoutes.has(route.id) ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} /></svg>
                  </button>
                  {editingRouteId === route.id ? <input autoFocus aria-label={planText.routeName} value={route.name}
                    onChange={event => planner.rename(route.id, event.target.value)}
                    onKeyDown={event => { if (event.key === 'Enter' || event.key === 'Escape') { planner.finishRename(); setEditingRouteId(null) } }}
                    className="min-w-0 flex-1 rounded border border-gray-300 bg-white px-2 py-1 text-sm" />
                    : <h3 className="min-w-0 flex-1"><button type="button" onClick={() => { if (editingRouteId) { planner.finishRename(); setEditingRouteId(null) } planner.selectRoute(route.id) }}
                      className="w-full truncate text-left text-base font-bold">{route.name || planText.routeName}</button></h3>}
                  {editingRouteId === route.id ? <label title={planText.routeColor} className="flex shrink-0 items-center">
                    <span className="sr-only">{planText.routeColor}</span>
                    <input type="color" aria-label={`${planText.routeColor}: ${route.name || planText.routeName}`} value={route.color || '#ff0000'}
                      onChange={event => planner.setRouteColor(route.id, event.target.value)} onBlur={planner.finishRename}
                      className="h-8 w-8 cursor-pointer rounded border border-gray-300 bg-white p-0.5" />
                  </label> : <button type="button" title={route.visible === false ? planText.showSavedRoute : planText.hideSavedRoute}
                    aria-label={`${route.visible === false ? planText.showSavedRoute : planText.hideSavedRoute}: ${route.name || planText.routeName}`}
                    aria-pressed={route.visible !== false} onClick={() => planner.setRouteVisibility(route.id, route.visible === false)}
                    className="rounded p-1 text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>{route.visible === false && <path d="M4 4l16 16"/>}</svg>
                  </button>}
                  <button type="button" title={editingRouteId === route.id ? planText.finishEdit : planText.editRoute}
                    aria-label={`${editingRouteId === route.id ? planText.finishEdit : planText.editRoute}: ${route.name || planText.routeName}`}
                    onClick={() => {
                      if (editingRouteId === route.id) { planner.finishRename(); setEditingRouteId(null) }
                      else { if (editingRouteId) planner.finishRename(); planner.selectRoute(route.id); setEditingRouteId(route.id) }
                    }} className="rounded p-1 text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d={editingRouteId === route.id ? 'M5 12l4 4L19 6' : 'M16.8 3.8l3.4 3.4M4 20l4-.8L19.5 7.7a2.4 2.4 0 00-3.4-3.4L4.8 15.6 4 20z'} />
                    </svg>
                  </button>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <PlanRouteSummary route={route} language={language} segmentInfo={planner.segmentInfo} />
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" onClick={() => shareTrip(route)} disabled={!tripShareParams(route)}
                      aria-label={`${planText.share}: ${route.name || planText.routeName}`}
                      className="rounded px-2 py-1 text-xs text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:bg-transparent">{planText.share}</button>
                  <button type="button" onClick={() => planner.deleteRoute(route.id)}
                    aria-label={`${planText.deleteRoute}: ${route.name || planText.routeName}`}
                    className="rounded px-2 py-1 text-xs text-red-700 hover:bg-red-100">{planText.deleteRoute}</button>
                  </div>
                </div>
                {route.id === planner.activeId && !collapsedRoutes.has(route.id) && (
                  <PlanRouteContents route={route} language={language} segmentInfo={planner.segmentInfo}
                    borderPostForNode={planner.borderPostForNode}
                    lengths={planner.trimmedRoute?.lengths ?? null}
                    selectedSegments={planSelectedSegments} onSelect={setPlanSelectedSegments}
                    onRemoveWaypoint={planner.removeWaypoint}
                    onOpenCountry={openPlannedCountry} onOpenBorderPost={openPlannedBorderPost}
                    onSelectFerry={segmentId => {
                      void openTransportSegment(segmentId, 'ferry', { updateUrl: true })
                      void planner.segmentBounds(segmentId).then(bounds => focusFerry(segmentId, bounds))
                        .catch(error => console.error('Could not focus ferry segment:', error))
                    }} />
                )}
              </li>
            ))}
          </ul>
        </aside>
      )}

      {/* Detail Sidebar */}
      <DetailSidebar
        isOpen={sidebarOpen && (!planMode || planDetailsOpen)}
        onClose={handleSidebarClose}
        selectedFeature={selectedFeature}
        onCountrySelect={handleCountrySelection}
        onBorderClick={handleBorderClick}
        onBorderPostClick={handleBorderPostClick}
        onBorderPostZoom={handleBorderPostZoom}
        onItineraryZoom={handleItineraryZoom}
        onItineraryClick={handleItineraryClick}
      >
        {selectedTrip && !planMode && showSavedRoutes && (
          <TripDetails
            key={selectedTrip.id}
            route={selectedTrip}
            language={language}
            onClose={handleSidebarClose}
            onPreview={bounds => {
              handleItineraryZoom(bounds)
              if (window.innerWidth < 1024) handleSidebarClose()
            }}
            onSelectFerry={(segmentId, bounds) => {
              focusFerry(segmentId, bounds)
              void openTransportSegment(segmentId, 'ferry', { updateUrl: true })
            }}
            onOpenCountry={openPlannedCountry}
            onOpenBorderPost={openPlannedBorderPost}
            onEdit={() => editTrip(selectedTrip.id)}
          />
        )}
      </DetailSidebar>

      {/* Disclaimer Popup */}
      <DisclaimerPopup
        isOpen={showDisclaimer}
        onAccept={handleDisclaimerAccept}
      />

      {/* Onboarding Tooltip */}
      <ColorSchemeOnboardingTooltip
        isOpen={showOnboardingTooltip}
        onClose={handleOnboardingTooltipClose}
      />
    </div>
  )
}

export default function WorldMapApp(props: WorldMapAppProps) {
  return (
    <ColorSchemeProvider>
      <WorldMapAppInner {...props} />
    </ColorSchemeProvider>
  )
}
