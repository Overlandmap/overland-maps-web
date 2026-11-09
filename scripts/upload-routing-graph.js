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

function parseArgs(argv) {
  const args = { input: 'routing-graph.json', execute: false, overwrite: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help') return { help: true };
    if (arg === '--execute') args.execute = true;
    else if (arg === '--overwrite') args.overwrite = true;
    else if (arg === '--input' || arg === '--project') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`);
      args[arg.slice(2)] = argv[++i];
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (args.execute && !args.project) throw new Error('--execute requires an explicit --project');
  if (args.overwrite && !args.execute) throw new Error('--overwrite requires --execute');
  return args;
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
    if (!idOkay(segment.id) || d.id !== segment.id || d.graph_id !== graph.graph_id ||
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

async function upload(graph, args) {
  let credential;
  let projectId = args.project;
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    let account;
    try { account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY); }
    catch (_) { throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY must contain valid JSON'); }
    if (projectId && account.project_id && account.project_id !== projectId)
      throw new Error('Service account project does not match --project');
    projectId = projectId || account.project_id;
    credential = cert(account);
  } else credential = applicationDefault();
  if (!projectId) throw new Error('--execute requires --project or a project_id in FIREBASE_SERVICE_ACCOUNT_KEY');
  const app = initializeApp({ credential, projectId });
  const db = getFirestore(app);
  const segments = graph.segments.map(s => db.collection('segment').doc(s.id));
  const nodes = graph.nodes.map(n => db.collection('node').doc(n.id));
  const newSegmentIds = new Set(graph.segments.map(s => s.id));
  const newNodeIds = new Set(graph.nodes.map(n => n.id));
  const existingSegmentRefs = await db.collection('segment').listDocuments();
  const existingNodeRefs = await db.collection('node').listDocuments();
  const staleSegmentRefs = existingSegmentRefs.filter(ref => !newSegmentIds.has(ref.id));
  const staleNodeRefs = existingNodeRefs.filter(ref => !newNodeIds.has(ref.id));
  const deleteRefs = [...staleSegmentRefs, ...staleNodeRefs];
  for (const segRef of staleSegmentRefs) {
    const geomRefs = await segRef.collection('geometry').listDocuments();
    deleteRefs.push(...geomRefs);
  }
  for (let i = 0; i < graph.segments.length; i++) {
    const segment = graph.segments[i];
    const geomRefs = await segments[i].collection('geometry').listDocuments();
    for (const geomRef of geomRefs) {
      const idx = Number(geomRef.id);
      if (!Number.isInteger(idx) || idx < 0 || idx >= segment.geometry_chunks.length) {
        deleteRefs.push(geomRef);
      }
    }
  }
  if (deleteRefs.length) {
    let deleted = 0;
    for (let i = 0; i < deleteRefs.length; i += 100) {
      const writer = db.bulkWriter();
      const pending = deleteRefs.slice(i, i + 100).map(ref =>
        writer.delete(ref).then(() => null, e => `${ref.path}: ${e.message}`));
      await writer.close();
      const failures = (await Promise.all(pending)).filter(Boolean);
      if (failures.length) throw new Error(`Cleanup incomplete: ${failures.length} delete(s) failed; first: ${failures[0]}`);
      deleted += pending.length;
      console.log(`Deleted ${deleted}/${deleteRefs.length} obsolete documents`);
    }
  }
  const jobs = [];
  for (let i = 0; i < graph.segments.length; i++) {
    const segment = graph.segments[i];
    for (let c = 0; c < segment.geometry_chunks.length; c++) {
      const ref = segments[i].collection('geometry').doc(String(c).padStart(6, '0'));
      jobs.push({ ref, data: { graph_id: graph.graph_id, index: c, content: segment.geometry_chunks[c] } });
    }
  }
  for (let i = 0; i < graph.segments.length; i++) jobs.push({ ref: segments[i], data: formatSegmentData(graph.segments[i].data) });
  for (let i = 0; i < graph.nodes.length; i++) jobs.push({ ref: nodes[i], data: graph.nodes[i].data });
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
  console.log(`Uploaded graph ${graph.graph_id} to project ${args.project}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/upload-routing-graph.js [--input routing-graph.json] [--project PROJECT_ID --execute] [--overwrite]');
    return;
  }
  const graph = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  const counts = validateGraph(graph);
  console.log(`Validated ${graph.graph_id}: ${JSON.stringify(counts)}`);
  if (!args.execute) { console.log('Dry run: no Firestore writes.'); return; }
  await upload(graph, args);
}

if (require.main === module) main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });
module.exports = { parseArgs, validateGraph, formatSegmentData };
