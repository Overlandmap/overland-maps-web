import { AuthProvider } from '../../../contexts/AuthContext'
import WorldMapApp from '../../../components/WorldMapApp'
import { transportSegmentIds } from '../../../lib/transport-segment-ids'

interface ShippingPageProps {
  params: { id: string }
}

/** A shipping segment: /shipping/<segment id>. */
export default function ShippingPage({ params }: ShippingPageProps) {
  return (
    <AuthProvider>
      <main className="h-screen relative">
        <WorldMapApp initialTransport={{ mode: 'shipping', id: params.id }} />
      </main>
    </AuthProvider>
  )
}

export function generateStaticParams() {
  return transportSegmentIds('shipping').map(id => ({ id }))
}
