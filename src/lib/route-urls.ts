/** Keep the published archive and its companion URLs consistent across map and planner. */
export function routeUrls() {
  const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
  const override = process.env.NEXT_PUBLIC_ROUTES_PMTILES_URL
  const archive = override || 'https://overlanding.io/routes.pmtiles'
  // Existing local companions remain usable when only the default archive URL changes.
  const companions = override || `${basePath}/routes.pmtiles`
  return {
    archive,
    tracks: process.env.NEXT_PUBLIC_ROUTES_TRACKS_URL || `${companions}.tracks.json`,
    graph: process.env.NEXT_PUBLIC_ROUTES_GRAPH_URL || `${companions}.graph.json`,
    geometry: process.env.NEXT_PUBLIC_ROUTES_GEOMETRY_URL || `${companions}.geometry`
  }
}
