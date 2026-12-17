import { AuthProvider } from '../../../contexts/AuthContext'
import WorldMapApp from '../../../components/WorldMapApp'
import { transportSegmentIds } from '../../../lib/transport-segment-ids'

interface FerryPageProps {
  params: { id: string }
}

/** A ferry segment: /ferry/<segment id>. */
export default function FerryPage({ params }: FerryPageProps) {
  return (
    <AuthProvider>
      <main className="h-screen relative">
        <WorldMapApp initialTransport={{ mode: 'ferry', id: params.id }} />
      </main>
    </AuthProvider>
  )
}

export function generateStaticParams() {
  return transportSegmentIds('ferry').map(id => ({ id }))
}
