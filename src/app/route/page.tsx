'use client'
import { useEffect, useState } from 'react'
import { AuthProvider } from '../../contexts/AuthContext'
import { useLanguage } from '../../contexts/LanguageContext'
import WorldMapApp from '../../components/WorldMapApp'
import { parseTripShare, type TripShareParams } from '../../lib/trip-share'
import { planLabels } from '../../lib/plan-i18n'

/** Shared trip links: https://www.overlandmap.ch/route/?waypoints=… opens the map and creates the trip. */
export default function RoutePage() {
  const { language } = useLanguage()
  const [shared, setShared] = useState<{ trip: TripShareParams | null; invalid: boolean } | null>(null)
  useEffect(() => {
    const parsed = parseTripShare(window.location.search)
    setShared(parsed === 'invalid' ? { trip: null, invalid: true } : { trip: parsed, invalid: false })
  }, [])
  return (
    <AuthProvider>
      <main className="h-screen relative">
        {shared?.invalid && (
          <p role="alert" className="absolute left-1/2 top-4 z-50 -translate-x-1/2 rounded bg-red-50 px-4 py-2 text-sm text-red-800 shadow">
            {planLabels(language).invalidTripLink}
          </p>
        )}
        {shared && <WorldMapApp initialTrip={shared.trip ?? undefined} />}
      </main>
    </AuthProvider>
  )
}
