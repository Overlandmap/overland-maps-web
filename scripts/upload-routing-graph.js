#!/usr/bin/env node
'use strict';

// No writes are made unless --execute and an explicit --project are supplied.
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const dotenv = require('dotenv');
const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

dotenv.config({ path: '.env.local' });
dotenv.config();

// Segment document IDs are the 5-character geohashes of the segment's start and
// end points, sorted and joined by '-'. Parallel segments between the same two
// cells add a 12-character suffix, for example 'u09tv-u0dpr' or 'u09tv-u0dpr-3f9a0c1b2d4e'.
const SEGMENT_ID_PATTERN = /^[0-9b-hjkmnp-z]{5}-[0-9b-hjkmnp-z]{5}(-[0-9a-f]{12})?$/;
function segmentDocumentId(segment) {
  if (!SEGMENT_ID_PATTERN.test(segment.id)) throw new Error(`Segment ID is not a geohash ID: ${segment.id}`);
  return segment.id;
}
const UPLOAD_TYPES = ['segments', 'nodes', 'both'];
const MODES = ['update', 'delete'];

function parseArgs(argv) {
  const args = { input: 'routing-graph.json', execute: false, emulator: false, upload: 'both', mode: 'update' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help') return { help: true };
    if (arg === '--execute') args.execute = true;
    else if (arg === '--emulator') args.emulator = true;
    else if (['--input', '--project', '--upload', '--mode'].includes(arg)) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`);
      args[arg.slice(2)] = argv[++i];
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!UPLOAD_TYPES.includes(args.upload)) throw new Error(`--upload must be one of: ${UPLOAD_TYPES.join(', ')}`);
  if (!MODES.includes(args.mode)) throw new Error(`--mode must be one of: ${MODES.join(', ')}`);
  if (args.execute && !args.project) throw new Error('--execute requires an explicit --project');
  return args;
}

/** Which Firestore collections a run reads and writes. */
function selectedCollections(args) {
  return { segments: args.upload !== 'nodes', nodes: args.upload !== 'segments' };
}

function formatSegmentData(data) {
  const formatted = { ...data };
  if (formatted.mode === 'land') {
    if (Array.isArray(formatted.countries) && formatted.countries.length === 1) {
      formatted.country = formatted.countries[0];
      delete formatted.countries;
    } else if (typeof formatted.country === 'string' && formatted.country) {
      delete formatted.countries;
    }
  }
  return formatted;
}

function validateGraph(graph) {
  if (graph.format_version !== 1 || !graph.graph_id || !Array.isArray(graph.segments) || !Array.isArray(graph.nodes))
    throw new Error('Invalid or unsupported graph format');
  const nodeMap = new Map(graph.nodes.map(n => [n.id, n]));
  const edgeMap = new Map(graph.segments.map(s => [s.id, s]));
  if (nodeMap.size !== graph.nodes.length || edgeMap.size !== graph.segments.length) throw new Error('Duplicate node or segment ID');
  const idOkay = id => typeof id === 'string' && id.length > 0 && id !== '.' && id !== '..' && !id.includes('/') && Buffer.byteLength(id) <= 1500;
  for (const node of graph.nodes) {
    if (!idOkay(node.id) || node.data.id !== node.id || node.data.graph_id !== graph.graph_id || !Array.isArray(node.data.connections))
      throw new Error(`Invalid node: ${node.id}`);
    for (const connection of node.data.connections) {
      const edge = edgeMap.get(connection.segment_id);
      if (!edge || !['start', 'end'].includes(connection.end)) throw new Error(`Invalid connection on ${node.id}`);
      const forward = connection.end === 'start';
      if (edge.data[forward ? 'start_node_id' : 'end_node_id'] !== node.id ||
          edge.data[forward ? 'end_node_id' : 'start_node_id'] !== connection.other_node_id ||
          connection.direction !== (forward ? 'forward' : 'reverse')) throw new Error(`Invalid connection direction on ${node.id}`);
    }
  }
  for (const segment of graph.segments) {
    segment.data = formatSegmentData(segment.data);
    const d = segment.data;
    if (!idOkay(segment.id) || !SEGMENT_ID_PATTERN.test(segment.id) || d.id !== segment.id || d.graph_id !== graph.graph_id ||
        !nodeMap.has(d.start_node_id) || !nodeMap.has(d.end_node_id) ||
        !Array.isArray(segment.geometry_chunks) || segment.geometry_chunks.length !== d.geometry_chunk_count ||
        d.geometry_encoding !== 'gzip-base64-json-lon-lat') throw new Error(`Invalid segment: ${segment.id}`);
    for (const [nodeId, end] of [[d.start_node_id, 'start'], [d.end_node_id, 'end']]) {
      const connections = nodeMap.get(nodeId).data.connections.filter(c => c.segment_id === segment.id && c.end === end);
      if (connections.length !== 1) throw new Error(`Missing or duplicate ${end} connection for ${segment.id}`);
    }
    if (segment.geometry_chunks.some(c => typeof c !== 'string' || c.length > 196608 || c.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(c)))
      throw new Error(`Invalid geometry chunks for ${segment.id}`);
    let raw, coords;
    try {
      raw = zlib.gunzipSync(Buffer.from(segment.geometry_chunks.join(''), 'base64'));
      coords = JSON.parse(raw.toString('utf8'));
    } catch (_) { throw new Error(`Cannot decode geometry for ${segment.id}`); }
    if (crypto.createHash('sha256').update(raw).digest('hex') !== d.geometry_sha256 ||
        !Array.isArray(coords) || coords.length !== d.geometry_coordinate_count || coords.length < 2 ||
        coords[0][0] !== d.start_vertex.longitude || coords[0][1] !== d.start_vertex.latitude ||
        coords[coords.length - 1][0] !== d.end_vertex.longitude || coords[coords.length - 1][1] !== d.end_vertex.latitude)
      throw new Error(`Geometry integrity check failed for ${segment.id}`);
    if (Buffer.byteLength(JSON.stringify(d)) > 900000) throw new Error(`Segment metadata too large: ${segment.id}`);
  }
  if (graph.nodes.some(n => Buffer.byteLength(JSON.stringify(n.data)) > 900000)) throw new Error('Node document too large');
  return { segments: graph.segments.length, nodes: graph.nodes.length,
           geometry_chunks: graph.segments.reduce((total, s) => total + s.geometry_chunks.length, 0) };
}

/** Every existing document of the selected collections, including segment geometry chunks. */
async function existingDocuments(db, selection) {
  const refs = [];
  if (selection.segments) {
    for (const segRef of await db.collection('segment').listDocuments()) {
      refs.push(...await segRef.collection('geometry').listDocuments());
      refs.push(segRef);
    }
  }
  if (selection.nodes) refs.push(...await db.collection('node').listDocuments());
  return refs;
}

async function deleteDocuments(db, refs) {
  let deleted = 0;
  for (let i = 0; i < refs.length; i += 100) {
    const writer = db.bulkWriter();
    const pending = refs.slice(i, i + 100).map(ref =>
      writer.delete(ref).then(() => null, e => `${ref.path}: ${e.message}`));
    await writer.close();
    const failures = (await Promise.all(pending)).filter(Boolean);
    if (failures.length) throw new Error(`Delete incomplete: ${failures.length} delete(s) failed; first: ${failures[0]}`);
    deleted += pending.length;
    console.log(`Deleted ${deleted}/${refs.length} existing documents`);
  }
}

/** Update mode: geometry chunks beyond a segment's chunk count are stale and removed from each segment being written. */
async function staleGeometryChunks(db, graph) {
  const refs = [];
  for (const segment of graph.segments) {
    const geomRefs = await db.collection('segment').doc(segmentDocumentId(segment)).collection('geometry').listDocuments();
    for (const ref of geomRefs) {
      const idx = Number(ref.id);
      if (!Number.isInteger(idx) || idx < 0 || idx >= segment.geometry_chunks.length) refs.push(ref);
    }
  }
  return refs;
}

async function reportLeftovers(db, graph, selection) {
  const leftovers = [];
  if (selection.segments) {
    const ids = new Set(graph.segments.map(s => s.id));
    leftovers.push(...(await db.collection('segment').listDocuments()).filter(ref => !ids.has(ref.id)).map(ref => ref.path));
  }
  if (selection.nodes) {
    const ids = new Set(graph.nodes.map(n => n.id));
    leftovers.push(...(await db.collection('node').listDocuments()).filter(ref => !ids.has(ref.id)).map(ref => ref.path));
  }
  if (leftovers.length) {
    console.log(`Update mode left ${leftovers.length} existing document(s) that are not in this graph, for example ${leftovers[0]}. Use --mode delete to remove them.`);
  }
}

async function upload(graph, args) {
  if (args.emulator && !process.env.FIRESTORE_EMULATOR_HOST) {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  }
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  let credential;
  let projectId = args.project;
  if (!emulatorHost && process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    let account;
    try { account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY); }
    catch (_) { throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY must contain valid JSON'); }
    if (projectId && account.project_id && account.project_id !== projectId)
      throw new Error('Service account project does not match --project');
    projectId = projectId || account.project_id;
    credential = cert(account);
  } else if (!emulatorHost) credential = applicationDefault();
  if (!projectId) throw new Error('--execute requires --project or a project_id in FIREBASE_SERVICE_ACCOUNT_KEY');
  const app = initializeApp(credential ? { credential, projectId } : { projectId });
  const db = getFirestore(app);
  const selection = selectedCollections(args);
  console.log(`Target: ${emulatorHost ? `Firestore emulator at ${emulatorHost}` : 'production Firestore'}, project ${projectId}`);

  if (args.mode === 'delete') {
    // Delete everything in the selected collections first, so nothing from an older graph remains.
    const refs = await existingDocuments(db, selection);
    console.log(`Deleting ${refs.length} existing documents before upload`);
    await deleteDocuments(db, refs);
  } else {
    // Update mode replaces the documents in this graph and never deletes anything else.
    if (selection.segments) await deleteDocuments(db, await staleGeometryChunks(db, graph));
    await reportLeftovers(db, graph, selection);
  }

  const jobs = [];
  if (selection.segments) {
    for (let i = 0; i < graph.segments.length; i++) {
      const segment = graph.segments[i];
      const segRef = db.collection('segment').doc(segmentDocumentId(segment));
      for (let c = 0; c < segment.geometry_chunks.length; c++) {
        jobs.push({ ref: segRef.collection('geometry').doc(String(c).padStart(6, '0')),
          data: { graph_id: graph.graph_id, index: c, content: segment.geometry_chunks[c] } });
      }
      jobs.push({ ref: segRef, data: formatSegmentData(segment.data) });
    }
  }
  if (selection.nodes) {
    for (const node of graph.nodes) jobs.push({ ref: db.collection('node').doc(node.id), data: node.data });
  }

  // Bounded writes prevent buffering the whole network and permit safe retries.
  let completed = 0;
  for (let i = 0; i < jobs.length; i += 100) {
    const writer = db.bulkWriter();
    const pending = jobs.slice(i, i + 100).map(({ ref, data }) =>
      writer.set(ref, data).then(() => null, e => `${ref.path}: ${e.message}`));
    await writer.close();
    const failures = (await Promise.all(pending)).filter(Boolean);
    if (failures.length) throw new Error(`Upload incomplete: ${failures.length} write(s) failed; first: ${failures[0]}`);
    completed += pending.length;
    console.log(`Uploaded ${completed}/${jobs.length} documents`);
  }
  console.log(`Uploaded graph ${graph.graph_id} (${args.upload}, ${args.mode} mode) to project ${projectId}`);
  if (args.upload !== 'both') {
    console.log(`Only ${args.upload} were uploaded. The ${args.upload === 'segments' ? 'node' : 'segment'} documents in Firestore were not changed and may not match this graph.`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log([
      'Usage: node scripts/upload-routing-graph.js [options]',
      '',
      '  --input FILE          routing graph JSON (default routing-graph.json)',
      '  --upload TYPE         segments, nodes or both (default both)',
      '  --mode MODE           update: overwrite the documents in this graph and keep others (default)',
      '                        delete: delete the selected collections first, then upload',
      '  --emulator            use FIRESTORE_EMULATOR_HOST or 127.0.0.1:8080',
      '  --project ID --execute   write to Firestore; without --execute only the graph is validated'
    ].join('\n'));
    return;
  }
  const graph = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  const counts = validateGraph(graph);
  console.log(`Validated ${graph.graph_id}: ${JSON.stringify(counts)}`);
  if (!args.execute) {
    console.log(`Dry run: no Firestore writes. A real run would ${args.mode} and upload: ${args.upload}.`);
    return;
  }
  await upload(graph, args);
}

if (require.main === module) main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });
module.exports = { SEGMENT_ID_PATTERN, segmentDocumentId, parseArgs, selectedCollections, validateGraph, formatSegmentData };
