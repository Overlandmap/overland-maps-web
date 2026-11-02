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

The defaults read `tracks.GPX` and country polygons from
`countries-10m.geojson` in the project root, and write `tracks-segmented.gpx`. Use `--input`,
`--output`, `--countries`, `--borders`, `--border-posts` and `--tolerance` to
override paths or the default **1,000 metre** matching tolerance. To run the
current full input explicitly:

```sh
/tmp/overland-routes-venv/bin/python scripts/segment_routes.py --input tracks.GPX --output tracks-segmented.gpx --tolerance 1000
```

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
- When a border line is coarse, an existing crossing can be relocated to the
  nearest approach to one of that border's posts, provided the post is within
  1 km of the same original track. The distance limit applies to **post to
  track**, not to the coarse border vertex. The report records the original
  crossing, the new track anchor, the post distance and the crossing shift.
  Passing near a post without crossing a corresponding border does not create
  a split. Reversed/duplicate country-pair border records share post
  associations, avoiding two cuts for the same crossing.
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
  full segment length**, including any sections outside all country polygons
  and any added border-post connections. Exactly 10% is retained. Smaller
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
- An original name starting with `Ferry` (case insensitive) makes each of its
  track parts one whole countryless ferry segment. Coastlines and crossings at
  sea do not split ferries. Their endpoints can connect to land routes.
- The 1,000 metre WGS84 distance tolerance matches existing junctions and route
  endpoints to other routes, and matches existing output nodes to border posts. Nearby
  parallel geometry is **not deduplicated**. One closest point is selected for
  each connected group of nearby source edges. A border post does not create a
  node or a split by itself.
- Explicit nearby junction matches and matches to the same border post are
  grouped around a representative coordinate. Unrelated nodes are not merged
  merely because they are close.
  A representative covering the connected anchors is selected when possible.
  Every member stays within 1,000 metres of the representative; groups do not
  grow indefinitely through chains of nearby points. A matched border post uses
  its existing database ID and database coordinate. Different border-post IDs
  remain distinct. Ambiguous matches are listed in the report.
- Every segment end matched to a border post is extended to the **exact post
  coordinate** with a short connection of at most 1 km. Original track points
  remain in a contiguous source core. Connections at shared nodes appear on
  both adjoining segments, so their endpoints physically coincide. All such
  connections are recorded in the segment and report. Country sampling and
  lengths include these connections. Node anchors retain the source locations
  and the final post coordinate for audit. Nearby junctions without a border
  post continue to share a node ID while retaining their own track geometry.
- Segments follow each original track's order between border-line intersections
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
| `tracks-segmented.segments.csv` | Segment ID, country list and assignment status, land/ferry mode, endpoint node IDs, length and point count. |
| `tracks-segmented.json` | The complete graph and route definitions, source-core ranges and endpoint connections, suitable for inspection and a later Firebase importer. |
| `tracks-segmented.report.json` | Counts, ambiguities, crossing relocations, endpoint connections, validation results and SHA-256 hashes of all input files. |

The generator verifies every original route against the exact ordered noded
source-core edges, including traversal direction and repetition, allowing only
the recorded post connections outside those cores. It verifies that matched
segment ends equal their border-post coordinates exactly. It checks split
provenance, node connections, and consistency of country labels with all
sampled evidence. The country samples cover the full segment length, but the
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
  <name>FRA | segment-...</name>
  <type>land</type>
  <extensions>
    <om:segment id="segment-..." country="FRA"
                startNode="..." endNode="..." lengthM="..." mode="land"
                countryStatus="assigned" sourceCoreStart="1" sourceCoreEnd="123">
      <om:endpointConnection end="start" borderPostId="..." lengthM="..."
                             sourceLon="..." sourceLat="..." />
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
        <om:segmentRef id="segment-..." direction="forward" />
        <om:segmentRef id="segment-..." direction="reverse" />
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
`mode="ferry"` identifies named ferry connections. The JSON graph uses
`format_version: 4` for recorded border-post connections and source-core ranges.
`sourceCoreStart`/`sourceCoreEnd` are zero-based indices in the segment's GPX
points, with the end exclusive. Segment IDs depend on mode and source-core
geometry before post connections, so changing country polygons does not change
segment identity or split locations.
`forward` follows the segment's recorded point order; `reverse` reverses that
order and its start/end nodes. An isolated original point is represented by an
`om:isolatedPoint` in its route part rather than a fabricated segment.
`sourceFile` records the supplied path; `sourceTrackIndex` is the one-based
position among tracks and routes in that source GPX file.

This version rejects antimeridian-crossing source edges instead of producing
incorrect country intersections across the world. The supplied GPX has none.
