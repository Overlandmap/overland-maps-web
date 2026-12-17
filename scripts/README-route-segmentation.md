# GPX route segmentation

`segment_routes.py` reads the source GPX and the existing local database exports
in `public/data`. It generates a GPX route network and companion review tables.
It does not connect to Firebase.

To export the resulting network JSON as vector tiles, see
[`README-network-pmtiles.md`](README-network-pmtiles.md).

From the repository root:

```sh
python3 -m venv /tmp/overland-routes-venv
/tmp/overland-routes-venv/bin/pip install -r scripts/requirements-route-segmentation.txt
/tmp/overland-routes-venv/bin/python scripts/segment_routes.py
/tmp/overland-routes-venv/bin/python -m unittest discover -s scripts -p test_segment_routes.py
```

Always use the virtual environment's Python for both installation and running
the script. Installing packages with a different `pip` can leave the script
using an older version from another Python environment.

If you see `AttributeError: module 'shapely' has no attribute 'make_valid'`,
check the Python environment: this script requires **Shapely 2.x**, including
its vectorized operations and STRtree query API. The requirements file installs
the supported version. Repeat the setup above, then run
`/tmp/overland-routes-venv/bin/python scripts/segment_routes.py`. The script now
checks compatibility at startup and reports the loaded Shapely version and
module path when incompatible, rather than failing later on `make_valid`.

The defaults read `tracks.GPX`, international border ways from
`international_borders.geojson`, and country polygons from
`countries-10m.geojson` in the project root, and write `tracks-segmented.gpx`.
The border ways' ISO alpha-2 country codes are mapped to polygon `ADM0_A3`
codes for border-post matching; ways without both country codes still split
tracks, but cannot use country-pair-dependent rules. The database border file
remains available via `--borders public/data/borders.geojson`. Use `--input`,
`--output`, `--countries`, `--borders`, `--border-posts` and `--tolerance` to
override paths or the default **1,000 metre** matching tolerance. To run the
current full input explicitly:

```sh
/tmp/overland-routes-venv/bin/python scripts/segment_routes.py --input tracks.GPX --output tracks-segmented.gpx --tolerance 1000
```

To group connected international border ways by country pair, run
`python3 scripts/join_international_borders.py`. It writes
`international_borders_joined.geojson`; use `--input` and `--output` to choose
other files. Only exactly matching endpoints are joined, and missing ISO codes
use country names as identifiers. Each connected component is one feature;
branches are represented as a MultiLineString so no geometry is retraced.
The `osm_way_ids` property records the original source way IDs. The joined
file can be selected for segmentation with `--borders international_borders_joined.geojson`.

For a conservative, reviewable country-polygon export, run
`/tmp/overland-routes-venv/bin/python scripts/build_country_polygons.py`.
It uses a closed border network only when its polygonized faces closely match
the reference country, including disconnected components; otherwise it keeps
the reference polygon. The accompanying report records the method and reason
for each country. It does not yet stitch precise land borders to reference
coastlines, so neighboring countries from different sources can overlap or
leave gaps. Do not treat this export as a seamless replacement without review.
To assign segments using this file, pass
`--countries countries-from-international-borders.geojson` to
`segment_routes.py`. Pass the same option to `create_network_pmtiles.py`,
which reassigns countries during export.

To extract a separate set of OSM country polygons directly from the planet
file, run `python3 scripts/extract_osm_country_polygons.py`. By default it
reads `../planet/planet-latest.osm.pbf` and writes
`countries-osm-admin2.geojson` and companion report and Osmium error log.
It selects level-2 relations with `ISO3166-1:alpha3`, preserving relation IDs
and full polygon geometry; the country code is also copied to `ADM0_A3` for
use with `--countries`. The report lists relations without a valid alpha-3 code,
unassembled geometries, and codes shared by multiple relations. Administrative
boundaries may include sea areas and overlapping claims.

To update border-post associations on an existing network without resegmenting
its source tracks, write a separate set of review files:

```sh
/tmp/overland-routes-venv/bin/python scripts/match_network_border_posts.py --input combined-segmented.json --output combined-segmented-post-matched.gpx
```

Use the resulting `combined-segmented-post-matched.json` as the PMTiles input
to publish those associations. Existing output files are protected unless
`--force` is supplied.

## Segment attributes from Firestore

After the segments are created, `segment_routes.py` reads the `segment`
collection of the Firebase project and copies hand-maintained attributes onto
the matching segments. The Firestore document ID is the segment ID. Only values
that exist (are not null) are copied, so `false` and `0` are kept, and a field
that is missing means "no information". Firestore is only read, never written.

| Field | Type | Applies to | Meaning |
| --- | --- | --- | --- |
| `duration_hours` | integer | all | Duration of the segment in hours. |
| `duration_days` | integer | all | Duration of the segment in days. |
| `escort` | boolean | land | `true` = an escort is needed; `false` or null = normal. |
| `permit` | boolean | land | `true` = a permit is needed; `false` or null = free. |
| `road_speed` | integer 0–4 | land | 0 or null = unknown, 1 = very slow (0–15 km/h), 2 = slow (15–60), 3 = normal (60–100), 4 = fast (100–130). |
| `unpaved` | boolean | land | Unpaved road; null = `false`. |
| `is_open` | integer (int64) | all | Status of the segment, copied unchanged (any integer, including 0 and negative values). |
| `shipping_transport` | enum | shipping | How the vehicle is shipped: `roro`, `container`, `flight`, `truck` or `train`; null = other. Replaces the former boolean `roro` (`true` became `roro`, `false` became `container`). |
| `port1`, `port2` | string | ferry, shipping | Firestore-maintained names for the segment's start and end ports. |
| `bike_only` | boolean | ferry, shipping | `true` = only bikes are carried; `false` or null = any vehicle. |
| `passenger_only` | boolean | ferry | `true` = only passengers and bicycles are carried; `false` or null = vehicles too. |
| `driver_excluded` | boolean | ferry | `true` = the driver must travel separately; `false` or null = the driver travels with the vehicle. |

A value for a mode the field does not apply to, or of the wrong type or range
(for example `road_speed: 9`), is not copied. These cases, the number of
segments with and without a document, and Firestore documents that have
attributes but whose ID is not in the new network (segment IDs change when the
tracks change) are listed in the report under `segment_attributes` and in
`warnings`. Check that last list after regenerating, or hand-entered values are
lost.

The project comes from `--firestore-project`, otherwise from
`FIREBASE_SERVICE_ACCOUNT_KEY` or `NEXT_PUBLIC_FIREBASE_PROJECT_ID` in `.env`.
Firestore is read before the segmentation starts, so a missing credential fails
at once. Use `--skip-firestore` to run without it; the fields are then absent.
`FIRESTORE_EMULATOR_HOST` selects an emulator.

The values are kept in the segmented network JSON. The `routing-graph.json`
builder copies `port1` and `port2` from Firestore without reverse geocoding, so
uploading the graph does not erase those fields. The remaining attributes are
also passed to `routes.pmtiles.graph.json` (used by the app) and written as
properties of segment features in the vector tiles.

Nodes include a seven-character geohash of the node coordinate. Segment IDs
join the five-character geohashes of the segment's start and end points in
sorted order (for example `u09tv-u0dpr`), so reversing a segment does not change
its ID. A five-character cell is about 4.9 km × 4.9 km. Parallel segments with the same hashes receive a source-track
suffix to keep them distinct. Interior geometry changes preserve these IDs as
long as the endpoint hashes and parallel-segment source identities remain the
same. Geohashes are grid cells: even a small endpoint move across a cell
boundary can change an ID. Adding or removing parallel segments can also add or
remove a suffix.

Country overlanding statuses come from `public/data/countries.json`, or the
file specified by `--country-statuses` (or directly from `overlanding` properties
on the country features). For multiple countries the lowest
known value (most restrictive) is used; segments with no known country status
omit the field. Restricted zones are read from `public/data/zones.geojson` (or
`--zones`): when a land or shipping segment lies at least **80%** inside a zone
polygon, the segment includes `"zone"` with that zone's `id` (`documentId`).
Old geometry-based IDs are retained as `legacy_id` for saved
route migration when geometry and node connectivity are still known. Regenerate
both the network and its PMTiles archive to use the new IDs.

Pass several files after `--input` to build **one combined network**. Quote
filenames containing spaces:

```sh
/tmp/overland-routes-venv/bin/python scripts/segment_routes.py \
  --input Asie1.GPX Asie2.GPX "Afrique du nord.GPX" \
  --output combined-segmented.gpx
```

The `--input` option may also be repeated, for example `--input Asie1.GPX
--input Asie2.GPX`. Tracks are processed together, so intersections and equal
segments are detected across files. Route IDs are unique within the combined
run and follow input-file order, then track/route order within each file. The
original source path and **one-based** track/route index are included in every
route definition and the routes CSV. The report's `sources.gpx_inputs` lists
every input and its SHA-256 hash; `sources.gpx` remains the first input for
compatibility with older single-file results. The output GPX must differ from
every input file.

For the smaller, one-track test currently saved in `routes.GPX`:

```sh
/tmp/overland-routes-venv/bin/python scripts/segment_routes.py --input routes.GPX --output route-segmented.gpx
```

This writes a separate set of `route-segmented.*` files. The earlier
`routes-segmented.*` files remain the previous, superseded full-file result.

## Geometry and topology

- Equal complete segments, including reversed coordinate sequences, are stored
  once. Land routes are split at intersections with **different original
  routes**, including crossings between sample points and the ends of shared
  sections. A track crossing or retracing itself does not create extra
  segments. Its loops, repeated coordinates and turnarounds remain in order
  inside the segment geometry.
- **Only database border lines and inter-route junctions create interior
  splits.** Country polygons, holes and coastlines never create cuts or insert
  coordinates. Country labels are assigned after the segment geometry is
  finalized. The former `--country-gaps` option has been removed.
- For each track intersection with an international border line, search for a
  compatible border post within **10 km** of the crossing. If the post is
  **less than 1 km** from the same track part, replace the split point with
  the closest point on that track to the post. Known incompatible country
  pairs are excluded, and the nearest eligible post is preferred. The search
  cannot move a split past another border crossing. Otherwise the original
  crossing remains the split point. The track geometry is preserved, and the
  report records the original and adjusted crossing coordinates and distances.
- Suppress a pair of consecutive crossings when both are genuine crossings of
  the same country pair, both match nearby border posts, and the source-track
  distance between them is **less than 10 km**. Known post-country associations
  must agree with the border pair. A crossing required by a route endpoint,
  another route, or a junction is retained. The geometry between crossings is
  kept in the adjoining segment; no track section is deleted. Suppressed
  pairs and their post IDs and lengths are recorded in the report.
- Coordinates use 12 decimal places to reconcile numerical intersection noise;
  this is separate from the 1 km matching tolerance.
- Country IDs come from the required `ADM0_A3` field in
  `countries-10m.geojson`. Use `--countries` to select another GeoJSON with
  the same field. Each land
  segment is labeled using point-in-polygon samples of its geometry. Original
  edges are sampled at midpoints and subdivided for sampling when longer than
  1 km; samples are weighted by WGS84 edge length. Sampling never changes the
  GPX geometry. Samples outside the land-mask polygons do not fragment coastal
  tracks or override evidence from points inside a country.
- Every segment records a `countries` list and `country_evidence`. A country
  appears in `countries` only when its sampled length is **at least 10% of the
  full segment length**, including any sections outside all country polygons. Exactly 10% is retained. Smaller
  country portions are listed in `ignored_countries` and remain visible in
  `country_evidence`; they do not affect the GPX name or country associations.
  This filter is applied after all splits and geometry adjustments and never
  changes a segment's geometry or nodes. A segment between meaningful database
  borders can intentionally span several countries above the threshold; this
  has `country_status: multi_country` and is not a warning.
  The convenience field `country` is populated only when the list has one
  entry; it is null for a multi-country segment. The filtered list, rather
  than a majority country, is authoritative. A segment with no country at or
  above 10% remains `unassigned` even if it has smaller country samples.
  Overlapping polygons at a sample are resolved by smallest polygon area, then
  country ID, and recorded in the report.
- Original names starting with `Ferry` or `Shipping ` (case insensitive) make
  each continuous track part one whole ferry or shipping segment. Their
  interiors are excluded from route intersections, nearby-junction matching and
  border-line cuts, including where a land track shares their geometry. Their
  endpoints can still connect to land routes. Ferries remain countryless in
  the segmented network; shipping segments retain sampled country labels.
- The 1,000 metre WGS84 distance tolerance matches existing junctions and route
  endpoints to other routes, and matches existing output nodes to border posts. Nearby
  parallel geometry is **not deduplicated**. One closest point is selected for
  each connected group of nearby source edges. A border post does not create a
  node or a split by itself.
- Before indexing, route endpoints within **50 m**
  (`ENDPOINT_CLUSTER_RADIUS_M`, capped at the tolerance) of each other are
  snapped to a single representative coordinate (one of the endpoints), so
  tracks that begin or end at the same place share one node. After segmentation,
  any segment that runs from a node back to itself over less than
  `MIN_INTERSECTION_SEGMENT_M` is dissolved: the two near-coincident boundary
  coordinates are collapsed to one in the source geometry (keeping the most
  anchored of the two -- a border crossing, then a route endpoint, then a
  junction) and the pass is repeated. Out-and-back spurs shorter than the limit
  are removed by collapsing their interior vertices. Route geometry is otherwise
  preserved: collapsing only moves terminal/near-coincident vertices by at most
  the radius. The report records `endpoint_clusters`,
  `dissolved_tiny_self_loops` and `tiny_self_loops_remaining`.
- After country assignment, a node joining segments with disjoint country
  lists can additionally match the closest compatible border post within
  **3 km**. Posts with known incompatible country pairs are excluded; posts
  without country-pair metadata remain eligible. This extended association
  changes only the node's `border_post_id` and metadata: segment geometry,
  segment IDs, node IDs, node coordinates and graph connections stay the same.
  Distinct nodes may reference the same post without being merged. The report
  lists added matches, their distances, and country transitions with no
  compatible post in range. Same-country junctions and route endpoints retain
  the usual 1 km matching behavior.
- Explicit nearby junction matches and matches to the same border post are
  grouped around a representative coordinate. Unrelated nodes are not merged
  merely because they are close.
  A segment's two endpoints are kept on separate nodes when the segment is at
  least `MIN_INTERSECTION_SEGMENT_M` long, even if the matching tolerance
  would otherwise group them. This preserves short ferries as routable edges.
  A representative covering the connected anchors is selected when possible.
  Every member stays within 1,000 metres of the representative; groups do not
  grow indefinitely through chains of nearby points. A matched border post uses
  its existing database ID and database coordinate. Different border-post IDs
  remain distinct. Ambiguous matches are listed in the report.
- A node may retain a nearby border-post ID and its database coordinate, but
  segment endpoints stay on their original tracks. Consequently, the node and
  attached segment endpoints can be up to the matching tolerance apart. The
  report and node anchors expose these associations; no geometry is added to
  bridge the gap.
- Segments follow each original track's order between border crossings
  and junctions with other routes. Every interior split is checked against
  those sources. Consecutive segments with the same assigned country at a
  border line are flagged for review of border/polygon alignment or a
  tangential touch. A segment
  may start and end at the same node (a loop, or two anchors of a nearby node).
- The output preserves horizontal geometry and original route names, order,
  direction, repeated visits and track-part breaks. It does not copy original
  timestamps, elevations or vendor-specific Garmin extensions into shared
  segment tracks.

## Output files

| File | Contents |
| --- | --- |
| `tracks-segmented.gpx` | Unique segments as GPX tracks; nodes as waypoints; complete topology and ordered original route definitions in extensions. |
| `tracks-segmented.routes.csv` | Original route ID/name, source path and one-based source track index, zero-based track-part and sequence indices, segment ID and forward/reverse direction. |
| `tracks-segmented.nodes.csv` | Node location, optional border-post ID, and one row for each attached segment and its `start` or `end`. Loops have both rows. |
| `tracks-segmented.segments.csv` | Segment ID, country list and assignment status, land/ferry/shipping mode, endpoint node IDs, length and point count. |
| `tracks-segmented.json` | The complete graph and route definitions, source-core ranges and endpoint connections, suitable for inspection and a later Firebase importer. |
| `tracks-segmented.report.json` | Counts, ambiguities, suppressed short crossing pairs, validation results and SHA-256 hashes of all input files. Includes `short_segments` (<1 km) and `tiny_segments` (<10 m), each with coordinates and the causing routes, border or endpoint. |
| `tracks-segmented-short.gpx` | Only the short (<1 km) and tiny (<10 m) segments, one track per segment with its length and cause in the track name, description and `om:segment` extension, plus the endpoint nodes as waypoints. For reviewing and fixing the responsible input geometry. |

The generator verifies every original route against the exact ordered noded
source edges, including traversal direction and repetition. It verifies that
no border-post connector was added and that matched segment ends remain within
the post-matching tolerance. It checks split provenance, node connections, and
consistency of country labels with all sampled evidence. The country samples
cover the full segment length, but the
1 km sampling limit is not a proof of complete polygon containment; a narrow
country visit between samples may be missed. Country assignment is deliberately
independent from the borders used to split. The report explicitly identifies
multi-country segments as an intentional result of the meaningful-border data.
Finally, the generated GPX is reparsed to verify every coordinate and segment
reference survived serialization.

## Smaller test case

The current one-track `routes.GPX` intersects one database border line:
Sweden–Norway. The result is **two segments and three nodes**. The first segment
records Germany, Denmark and Sweden; the second records Norway. The two
international water crossings earlier in the track do not have meaningful
border lines in this database and therefore do not create splits. This is
intentional; not every European country boundary is a segmentation boundary.

## GPX extensions

GPX 1.1 has no native shared-segment or route-network model. The file remains
ordinary GPX 1.1, using the extension namespace
`https://overland-maps.org/xmlns/route-network/1` (`om`). Standard GPX readers can
display the segment tracks and node waypoints. A reader must preserve custom
extensions to retain the graph and original-route definitions.

```xml
<wpt lat="..." lon="...">
  <name>existing-border-post-id-or-generated-node-id</name>
  <extensions>
    <om:node id="..." borderPostId="...">
      <om:kind>border_post</om:kind>
      <om:anchor lon="..." lat="..." />
      <om:connection segment="segment-..." end="start" />
      <om:connection segment="segment-..." end="end" />
    </om:node>
  </extensions>
</wpt>
<trk>
  <name>FRA | u09tunq-u0dnu1m</name>
  <type>land</type>
  <extensions>
    <om:segment id="u09tunq-u0dnu1m" country="FRA" overlanding="3"
                startNode="..." endNode="..." lengthM="..." mode="land"
                countryStatus="assigned" sourceCoreStart="1" sourceCoreEnd="123">
      <om:country id="FRA" />
    </om:segment>
  </extensions>
  <trkseg><!-- GPX trkpt geometry --></trkseg>
</trk>
<extensions>
  <om:routeNetwork version="1" nodeToleranceM="1000">
    <om:route id="route-001" name="Original route name" sourceType="trk" mode="land"
              sourceFile="Asie1.GPX" sourceTrackIndex="1">
      <om:part index="0">
        <om:segmentRef id="u09tunq-u0dnu1m" direction="forward" />
        <om:segmentRef id="u09tunq-u0dnu1m" direction="reverse" />
      </om:part>
    </om:route>
  </om:routeNetwork>
</extensions>
```

`borderPostId` is omitted on other nodes. `countryStatus` distinguishes
`assigned` (one country), `multi_country`, `unassigned` and `ferry`.
`country=""` means the convenience single-country attribute is not populated;
read the repeated `om:country` children for the full country list. A
multi-country segment has one child per country and is fully labeled.
`mode="ferry"` and `mode="shipping"` identify those named connections. The JSON graph uses
`format_version: 4` for source-core ranges and endpoint-connection metadata;
new runs leave endpoint connections empty.
`sourceCoreStart`/`sourceCoreEnd` are zero-based indices in the segment's GPX
points, with the end exclusive. Segment IDs depend on endpoint node geohashes
and, where needed, source-track provenance. Country polygons do not determine
segment identity or split locations.
`forward` follows the segment's recorded point order; `reverse` reverses that
order and its start/end nodes. An isolated original point is represented by an
`om:isolatedPoint` in its route part rather than a fabricated segment.
`sourceFile` records the supplied path; `sourceTrackIndex` is the one-based
position among tracks and routes in that source GPX file.

This version rejects antimeridian-crossing source edges instead of producing
incorrect country intersections across the world. The supplied GPX has none.
