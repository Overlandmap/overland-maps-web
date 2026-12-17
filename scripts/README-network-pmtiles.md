# Route network PMTiles

`create_network_pmtiles.py` converts a segmented network JSON into a PMTiles
archive with separate `segments` and `nodes` vector layers. It reads border
post names from the local GeoJSON export and country polygons from
`countries-10m.geojson`. The input must be the segmented **JSON** file, not
the companion GPX; the JSON contains the route and node metadata used by the
exporter. For example, use `--input combined-segmented.json`. 

The script needs the Python dependencies used by the segmentation script and a
version of [Tippecanoe](https://github.com/felt/tippecanoe) that writes PMTiles.
From the project root, for example:

```sh
python3 -m venv /tmp/overland-routes-venv
/tmp/overland-routes-venv/bin/python -m pip install -r scripts/requirements-route-segmentation.txt
brew install tippecanoe
/tmp/overland-routes-venv/bin/python scripts/create_network_pmtiles.py
```

The defaults read `combined-segmented.json`, `countries-10m.geojson` and
`public/data/border-posts.geojson`, and write `segments-nodes.pmtiles` plus
`segments-nodes.pmtiles.report.json`, `segments-nodes.pmtiles.tracks.json`,
`segments-nodes.pmtiles.graph.json` and `segments-nodes.pmtiles.geometry`.
The track index contains the full source-coordinate bounds and integer-kilometre
length used to zoom to and describe each track on the map. Deploy the matching
index, routing graph and geometry file alongside their archive. The graph stores
byte offsets for individual segment geometries, so the planner can load only
the first and last segment. A server can use HTTP byte ranges; a full-file
response also works. Set `NEXT_PUBLIC_ROUTES_GEOMETRY_URL` if this companion is
hosted separately. If the output is `routes.pmtiles` in the project root,
`npm run dev` and `npm run build` synchronize the matching assets to `public/`
automatically. Override
paths and zoom levels as needed:

The routing graph also carries each segment's name, `start_coordinate` and
`end_coordinate` (longitude, latitude). Plan mode uses these coordinates to
place flags on older saved routes and to relocate flags when trimming an end.
It also carries `mode`, `countries` and the numeric `overlanding` status from
the exported segment properties. The plan panel uses the country codes to
display localized country badges and combine land and ferry segments in the
same country. Ferries between different countries and shipping segments remain
separate tiles.
Segments also carry the hand-maintained attributes (`duration_hours`,
`duration_days`, `escort`, `permit`, `road_speed`, `unpaved`, `is_open`, `shipping_transport`,
`driver_excluded`, `bike_only`, `passenger_only`) when the segmented network has them; absent values are
omitted. See the segmentation README.
Its `border_post_nodes` mapping links graph-node IDs to border-post IDs. This
also supports nearby post associations where the node retains its original ID
and coordinates; older graphs with post IDs as node IDs remain supported.

```sh
/tmp/overland-routes-venv/bin/python scripts/create_network_pmtiles.py \
  --input combined-segmented.json \
  --countries countries-10m.geojson \
  --border-posts public/data/border-posts.geojson \
  --output segments-nodes.pmtiles --min-zoom 0 --max-zoom 14
```

Use `--force` to replace an existing archive and its report. The input network,
country data and border-post data are never overwritten.
To use the generated review polygons instead, specify
`--countries countries-from-international-borders.geojson`. The exporter
reassigns countries from this file, so use the same option for segmentation
and export when consistent labels are required. See the segmentation README
for the generated file's limitations.

## Layers and properties

### `segments` — LineString or Point

| Property | Meaning |
| --- | --- |
| `id` | Stable segment ID from the input network. |
| `name` | First track name; the `Ferry ` or `Shipping ` prefix is removed. |
| `index` | Zero-based position in the first land track, counting across parts. |
| `tracks` | JSON string containing every track ID, name, zero-based index, part index and direction for this segment. |
| `country_code` | `ADM0_A3` code when exactly one country qualifies. |
| `countries` | Comma-separated qualifying codes for land, or, for `ferry` and `shipping` segments, the two endpoint codes in first-track order (including duplicates). |
| `country_count` | Number of qualifying country codes. |
| `country_1`, `country_2`, … | Individual qualifying country codes, useful for filters on multi-country segments. |
| `overlanding` | Numeric country status: 0 forbidden, 1 dangerous, 2 restricted, 3 open. For multiple countries, the most restrictive known value; omitted when none is known. |
| `mode` | `land`, `ferry`, or `shipping`. A first track name starting with `Shipping ` sets `shipping` (case insensitive). |
| `representation` | `line` normally; `point` for a segment too small to represent as a line at the maximum zoom. |
| `length_m` | Segment length in metres, including any connections to border posts. |
| `segment_length_km` | Segment length in kilometres, rounded to the nearest integer. |
| `track_length_km` | Full length of the first referenced track in kilometres, rounded to the nearest integer. |
| `start_node`, `end_node` | Endpoint node IDs. |
| `port1`, `port2` | Reverse-geocoded names at the start and end of ferry/shipping segments longer than 1 km. |
| `duration_hours`, `duration_days`, `escort`, `permit`, `road_speed`, `unpaved`, `is_open`, `shipping_transport`, `driver_excluded`, `bike_only`, `passenger_only` | Hand-maintained attributes copied from the segmented network (see the segmentation README). Each is written only when the segment has a value, so a missing property means "no information". `road_speed` is 0–4 (0 unknown, 1 very slow, 2 slow, 3 normal, 4 fast); the other fields are booleans or whole numbers. |

Track lengths sum the lengths of every segment traversal across all track parts,
including repeated traversals, before rounding. Shared segment features use their
first track reference for `track_length_km`; the companion index holds lengths
for all tracks.

Country associations are **recalculated** for the tiles from the selected
polygons using the segmenter's point sampling and 10% minimum share of the
full segment length. Codes come from each polygon's `ADM0_A3` field. This means
an older network JSON generated with 50m polygons can be exported with the new
10m labels without changing its geometry. The input JSON and its companion GPX
are not changed; rerun the segmentation script separately if those files
should also carry the new country labels. The report records the hashes of the
network, polygons and border-post files and how many country lists changed.
Status values come from `public/data/countries.json`; use `--country-statuses`
to select another country data file. The status is recalculated with the country
labels for each export. The border posts' `is_open` stays on the `nodes` layer; a segment's own `is_open` comes from Firestore (see the attribute row below).

### `nodes` — Point

| Property | Meaning |
| --- | --- |
| `id` | Node ID from the input network. |
| `geohash` | Seven-character geohash of the node coordinate. |
| `type` | `border_post` or `port`. Other nodes are omitted. |
| `border_post` | Linked border-post document ID, for border posts. |
| `name` | Border-post name or nearest OpenStreetMap city name for a port. |
| `is_open` | Status from the border-post record, for border posts. |

Border posts take precedence over ports. Port names are looked up using the
Overpass API's OpenStreetMap nodes tagged `place=city`, selecting the nearest
city by geodesic distance. The results, including their distance, are cached in
`port-city-cache.json`; use `--port-cache` to change that path or
`--overpass-url` to select an Overpass server. An internet connection is needed
for ports absent from the cache. If Overpass is unavailable, use
`--geocoder nominatim --port-cache port-city-nominatim-cache.json` for reverse
geocoding instead. Nominatim returns a nearby indexed address, so its settlement
name is approximate and can be a town or village rather than the nearest city.
If no settlement is returned, the first part of the detailed address is used
instead (for example, a governorate).
Alternatively set `MAPBOX_ACCESS_TOKEN` in the environment and use
`--geocoder mapbox --port-cache port-city-mapbox-cache.json`. Mapbox requests
use permanent geocoding because their results are stored in the cache and
archive. [Mapbox requires geocoding responses to be used with a Mapbox map](https://docs.mapbox.com/api/search/geocoding/#geocoding-api-pricing). Mapbox returns a place containing or near the queried point, which is
not guaranteed to be the geographically nearest city. For offshore terminals
with no nearby result, the script tries the relevant endpoint from the ferry
track name as a forward-search hint, and records the lookup method in the
report. The separate caches avoid mixing lookup methods. OpenStreetMap data
© OpenStreetMap contributors.

Ferry endpoint countries use the polygon containing the endpoint, or the nearest
polygon when the endpoint is offshore. Endpoint IDs on segments can refer to
nodes omitted from the tiles. The report includes the port lookup results and
the distance to each inferred ferry endpoint country.
Ferry and shipping segments longer than 1 km also receive `port1` and `port2`
names by reverse-geocoding their start and end nodes with Nominatim. The results
are cached separately in `port-segment-nominatim-cache.json`; use
`--segment-port-cache` to choose another cache (when `--geocoder nominatim` is
selected, the existing `--port-cache` is reused). Segments of 1 km or less and
land segments do not receive these fields.

The default archive covers zooms 0–14. Points are retained at all zooms, and
the maximum zoom keeps the input line detail subject to vector-tile coordinate
quantization and clipping at tile edges. Lower zooms use normal line
simplification for display. No feature dropping or tile-size limits are enabled.
If a segment collapses to a single grid cell at maximum zoom, it is stored as
a Point feature in the `segments` layer with the same ID, length, country
fields and `representation=point`. This prevents very short segments from
disappearing. To display them, add a circle/symbol style for Point features in
the `segments` layer in addition to the usual line style. The report lists
these segment IDs and lengths. Keep the source GPX or JSON for the original
coordinates.

Coordinates outside Web Mercator's latitude range (approximately
−85.0511° to +85.0511°) are rejected because they cannot be represented
faithfully in these tiles.

The report includes source and archive SHA-256 hashes, counts and zoom levels.
When the `pmtiles` CLI is on `PATH`, the archive structure is verified before
the output is replaced; otherwise, the PMTiles header is checked.
