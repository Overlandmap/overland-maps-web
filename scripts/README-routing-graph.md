# Routing graph and Firestore upload

`create_routing_graph.py` turns the segmented network into `routing-graph.json`.
The output includes every source node, including ordinary junctions omitted
from the PMTiles visualization. It records source routes for review; the upload
creates only `segment` and `node` entities and segment geometry subcollections.

```sh
/tmp/overland-routes-venv/bin/python scripts/create_routing_graph.py
node scripts/upload-routing-graph.js                         # validation only
node scripts/upload-routing-graph.js --project PROJECT_ID --execute
```

Regenerate with `--force` if the output already exists. Use `--input`,
`--border-posts`, `--tile-report` and `--output` to change the inputs and
output. The PMTiles report supplies port names and ferry endpoint country codes;
its source hash must match the input network. Pass `--tile-report ''` to omit
it: port names and ferry endpoint countries will then not be enriched.

The uploader uses `FIREBASE_SERVICE_ACCOUNT_KEY` (a JSON service account, as in
the other project scripts) or Application Default Credentials. `--project` is
required for writes; it must match the service account project when specified.
Set `FIRESTORE_EMULATOR_HOST` to target an emulator. By default the script
checks for existing segment/node IDs and refuses to overwrite them. Use
`--execute --project PROJECT_ID --overwrite` only when replacement is intended.
It never deletes records that aren't in the new graph. A failed upload can be
partial; after investigating, `--overwrite` can resume it. Extra geometry
chunk documents from older versions are ignored because readers must read
exactly `geometry_chunk_count` chunks. If a previous graph has different
segment/node IDs, old documents remain; query on `graph_id` or explicitly
manage their removal separately. Writes are not atomic across the entire graph.

## Model

- `segment/{segment_id}` is an edge. `start_node_id` and `end_node_id` are
  Firestore document IDs in `node`. `start_vertex` and `end_vertex` describe
  the first and last original geometry vertices. `length_m` is the original
  geometry length; `routing_length_m` also includes the straight connectors to
  the linked nodes. `countries` contains land associations or, for a ferry,
  the two endpoint codes in segment geometry order. `tracks` records every
  original track, its zero-based segment index and traversal direction.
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
