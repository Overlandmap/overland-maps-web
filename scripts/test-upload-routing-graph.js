'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { validateGraph, parseArgs, selectedCollections, formatSegmentData, segmentDocumentId, SEGMENT_ID_PATTERN } = require('./upload-routing-graph');

const PYTHON = process.env.ROUTES_PYTHON || '/tmp/overland-routes-venv/bin/python';

/** Build a small routing graph with the real exporter, so the test does not depend on files on disk. */
function buildGraph() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-graph-test-'));
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(__dirname))})
from segment_routes import NetworkBuilder
from create_routing_graph import create_graph
def route(name, *paths):
    return {"id": name, "name": name, "source_type": "trk", "paths": [list(p) for p in paths]}
network = NetworkBuilder([route("a", [(-0.5, 0), (0.5, 0)]), route("b", [(0, -0.5), (0, 0.5)])], [], [], [], 100).build()
graph = create_graph(network, "0" * 64, [])
json.dump(graph, open(${JSON.stringify(path.join(dir, 'graph.json'))}, "w"))
`;
  execFileSync(PYTHON, ['-c', script], { stdio: ['ignore', 'ignore', 'inherit'] });
  return JSON.parse(fs.readFileSync(path.join(dir, 'graph.json'), 'utf8'));
}

test('validates all stored geometries and graph links', () => {
  const graph = buildGraph();
  const result = validateGraph(graph);
  assert.equal(result.segments, graph.segments.length);
  assert.equal(result.nodes, graph.nodes.length);
  assert.deepEqual(formatSegmentData({ mode: 'land', countries: ['ESP'] }), { mode: 'land', country: 'ESP' });
  assert.deepEqual(formatSegmentData({ mode: 'land', countries: ['ESP', 'PRT'] }), { mode: 'land', countries: ['ESP', 'PRT'] });
  assert.deepEqual(formatSegmentData({ mode: 'ferry', countries: ['ESP'] }), { mode: 'ferry', countries: ['ESP'] });
  graph.nodes.find(n => n.data.connections.length).data.connections[0].direction = 'wrong';
  assert.throws(() => validateGraph(graph), /direction/);
});

test('segment document IDs are the 5-character start and end geohashes', () => {
  const graph = buildGraph();
  for (const segment of graph.segments) {
    assert.match(segment.id, SEGMENT_ID_PATTERN);
    assert.equal(segmentDocumentId(segment), segment.id);
  }
  assert.equal(segmentDocumentId({ id: 's0000-s00h2-3f9a0c1b2d4e' }), 's0000-s00h2-3f9a0c1b2d4e');
  // IDs from older networks (7-character node geohashes) are rejected instead of being uploaded.
  assert.throws(() => segmentDocumentId({ id: '4qmw302-4qt9g34' }), /geohash/);
  const old = buildGraph();
  const previous = old.segments[0].id, legacy = '4qmw302-4qt9g34';
  old.segments[0].id = old.segments[0].data.id = legacy;
  for (const node of old.nodes) for (const connection of node.data.connections) if (connection.segment_id === previous) connection.segment_id = legacy;
  assert.throws(() => validateGraph(old), /Invalid segment: 4qmw302-4qt9g34/);
});

test('write operations require a project and explicit execute', () => {
  assert.throws(() => parseArgs(['--execute']), /project/);
  assert.throws(() => parseArgs(['--execute', '--emulator']), /project/);
  assert.equal(parseArgs([]).execute, false);
  assert.throws(() => parseArgs(['--overwrite']), /Unknown argument/);
});

test('emulator uploads use the configured host without production credentials', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-upload-test-'));
  try {
    const graphPath = path.join(dir, 'graph.json');
    const mockPath = path.join(dir, 'firebase-mock.js');
    fs.writeFileSync(graphPath, JSON.stringify({
      format_version: 1, graph_id: 'test', segments: [],
      nodes: [{ id: 'node1', data: { id: 'node1', graph_id: 'test', connections: [] } }]
    }));
    fs.writeFileSync(mockPath, `
const Module = require('module');
const load = Module._load;
Module._load = function(request, ...args) {
  if (request === 'firebase-admin/app') return {
    initializeApp: options => {
      if ('credential' in options) throw new Error('Emulator used credentials');
      console.log('Mock target: ' + process.env.FIRESTORE_EMULATOR_HOST + ', project ' + options.projectId);
      return options;
    },
    cert: () => { throw new Error('Unexpected service account'); },
    applicationDefault: () => { throw new Error('Unexpected application credentials'); }
  };
  if (request === 'firebase-admin/firestore') return {
    getFirestore: () => ({
      collection: name => ({
        listDocuments: async () => [],
        doc: id => ({ path: name + '/' + id })
      }),
      bulkWriter: () => ({
        set: async (ref, data) => console.log('Mock write: ' + ref.path + ' ' + data.graph_id),
        close: async () => {}
      })
    })
  };
  return load.call(this, request, ...args);
};
`);
    const env = { ...process.env, FIREBASE_SERVICE_ACCOUNT_KEY: 'invalid JSON' };
    delete env.FIRESTORE_EMULATOR_HOST;
    const run = (args, extraEnv = {}) => execFileSync(process.execPath, [
      '--require', mockPath, path.join(__dirname, 'upload-routing-graph.js'),
      '--input', graphPath, '--project', 'demo-project', ...args
    ], { cwd: dir, env: { ...env, ...extraEnv }, encoding: 'utf8' });

    const local = run(['--execute', '--emulator']);
    assert.match(local, /Target: Firestore emulator at 127\.0\.0\.1:8080, project demo-project/);
    assert.match(local, /Mock target: 127\.0\.0\.1:8080, project demo-project/);
    assert.match(local, /Mock write: node\/node1 test/);
    for (const args of [['--execute', '--emulator'], ['--execute']]) {
      const custom = run(args, { FIRESTORE_EMULATOR_HOST: 'localhost:9090' });
      assert.match(custom, /Mock target: localhost:9090, project demo-project/);
      assert.match(custom, /Mock write: node\/node1 test/);
    }
    assert.doesNotMatch(run(['--emulator']), /Mock (target|write):/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('upload selection and mode default to both and update', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.upload, 'both');
  assert.equal(defaults.mode, 'update');
  assert.deepEqual(selectedCollections(defaults), { segments: true, nodes: true });
  assert.deepEqual(selectedCollections(parseArgs(['--upload', 'segments'])), { segments: true, nodes: false });
  assert.deepEqual(selectedCollections(parseArgs(['--upload', 'nodes'])), { segments: false, nodes: true });
  assert.equal(parseArgs(['--mode', 'delete']).mode, 'delete');
});

test('rejects unknown upload types and modes', () => {
  assert.throws(() => parseArgs(['--upload', 'routes']), /--upload must be one of/);
  assert.throws(() => parseArgs(['--mode', 'replace']), /--mode must be one of/);
  assert.throws(() => parseArgs(['--upload']), /Missing value for --upload/);
});
