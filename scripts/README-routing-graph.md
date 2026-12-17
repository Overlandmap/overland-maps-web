# Routing graph and Firestore upload

`create_routing_graph.py` turns the segmented network into `routing-graph.json`.
The output includes every source node, including ordinary junctions omitted
from the PMTiles visualization. It records source routes for review; the upload
creates only `segment` and `node` entities and segment geometry subcollections.

```sh
/tmp/overland-routes-venv/bin/python scripts/create_routing_graph.py
node scripts/upload-routing-graph.js                         # validation only
node scripts/upload-routing-graph.js --project PROJECT_ID --execute                 # update both
node scripts/upload-routing-graph.js --project PROJECT_ID --execute --upload nodes  # nodes only
node scripts/upload-routing-graph.js --project PROJECT_ID --execute --mode delete   # replace all
node scripts/upload-routing-graph.js --project PROJECT_ID --execute --emulator      # local emulator
```

The defaults read `combined-segmented-post-matched.json` and its matching
`routes.pmtiles.report.json`. The report comes from the same
`create_network_pmtiles.py --output routes.pmtiles` run used to produce the app's
PMTiles assets.
Regenerate with `--force` if the output already exists. Use `--input`,
`--border-posts`, `--tile-report` and `--output` to change the
inputs and output. The PMTiles report supplies node port names and ferry
endpoint country codes; its source hash must match the input network.
Firestore-maintained `port1` and `port2` values are fetched with the other
segment attributes and included only when non-null; the graph builder does not
reverse-geocode them. Pass
`--tile-report ''` to omit node-name and endpoint-country enrichment; this does
not affect the Firestore segment attributes.

The uploader uses `FIREBASE_SERVICE_ACCOUNT_KEY` (a JSON service account, as in
the other project scripts) or Application Default Credentials. `--project` is
required for writes; it must match the service account project when specified
for production. Use `--emulator` to target the Firestore emulator at
`127.0.0.1:8080` without production credentials. To use a different emulator,
set `FIRESTORE_EMULATOR_HOST` to `host:port`; this also selects the emulator
without `--emulator`. The uploader logs the target before making changes.

Options:
- `--upload segments|nodes|both` selects the collections to write (default `both`).
  `segment` documents include their `geometry` subcollection.
- `--mode update` (default) overwrites the documents in the graph and never
  deletes others. Stale geometry chunks beyond a segment's chunk count are
  removed from each segment being written. Documents that are not in the graph
  are listed in the output and left in place.
- `--mode delete` first deletes every existing document in the selected
  collections, then uploads the graph. Use it to remove documents from an older
  network, such as segments with the previous ID format.

Uploading only one type leaves the other unchanged, so the two may not match
each other. Dry runs without `--execute` only validate the file.

## Model

- `segment/{segment_id}` is an edge. The document ID is the segment ID: the
  five-character geohashes of the segment's start and end points, sorted and
  joined by `-`, with a 12-character suffix for parallel segments between the
  same two cells (for example `u09tv-u0dpr` or `u09tv-u0dpr-3f9a0c1b2d4e`). The
  uploader rejects any other ID format, so regenerate graphs built before this
  change. `start_node_id` and `end_node_id` are
  Firestore document IDs in `node`. `start_vertex` and `end_vertex` describe
  the first and last original geometry vertices. `length_m` is the original
  geometry length; `routing_length_m` also includes the straight connectors to
  the linked nodes. If a `land` segment is matched to a single country, its code
  is stored in `country` (with no `countries` field); multi-country or `ferry`
  segments store `countries`. `overlanding` and `zone` are included when present
  on the segment, and so are the hand-maintained attributes `duration_hours`,
  `duration_days`, `escort`, `permit`, `road_speed`, `unpaved`, `is_open`,
  `shipping_transport`, `port1`, `port2`, `driver_excluded`, `bike_only` and
  `passenger_only` (see the segmentation README), so an upload keeps them.
  `port1` and `port2` are Firestore-maintained names for a segment's start and
  end ports and are included when non-null. `tracks` records every original
  track, its zero-based segment index and traversal direction.
- `node/{node_id}` has a `location`, optional border-post details or port name,
  and `connections`. Each connection specifies `segment_id`, which `end` of
  that segment meets this node, `other_node_id`, and the outward `direction`:
  `forward` means start to end, `reverse` means end to start. These IDs are
  strings and can be resolved as document references in the corresponding
  collection.
- `segment/{segment_id}/geometry/{000000,000001,...}` contains `content`
  strings. Read the first `geometry_chunk_count` documents in index order,
  concatenate the strings, base64-decode, gunzip and JSON-decode. The result is
  the original list of `[longitude, latitude]` pairs in start-to-end order.
  Use `geometry_sha256` to verify the decompressed JSON bytes. This representation
  is lossless and splits long geometries below Firestore document size limits.
- `routes` in the local JSON retains the original track parts and their ordered
  segment IDs/directions. It is not uploaded as a separate collection.

For a route step, start with the current node, choose a connection, resolve its
segment and travel to `other_node_id`. Use the geometry as stored for `forward`
and reverse it for `reverse`. When a geometry endpoint differs from its linked
node, join them with the straight connector; the connector length and total
routing distance are recorded explicitly. These connectors are approximations,
not surveyed roads. The geometry itself is not changed.

GPX traversal direction is not evidence of legal one-way restrictions. The
`observed_directions` list records how the source tracks traverse each segment;
`directionality` is `unknown`, and connections describe both geometric
orientations. A routing client must supply its own policy for unknown road and
ferry directionality and any access restrictions. Traversing both orientations
is an assumption, not a statement that both are permitted.

Port names from the PMTiles report may include Mapbox geocoding results. See
[Mapbox's geocoding documentation](https://docs.mapbox.com/api/search/geocoding/#geocoding-api-pricing)
for usage restrictions. Names are approximate and are not routing constraints.
