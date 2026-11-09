'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { validateGraph, parseArgs, formatSegmentData } = require('./upload-routing-graph');

test('validates all stored geometries and graph links', () => {
  const graph = JSON.parse(fs.readFileSync('routing-graph.json', 'utf8'));
  const result = validateGraph(graph);
  assert.equal(result.segments, graph.segments.length);
  assert.equal(result.nodes, graph.nodes.length);
  assert.deepEqual(formatSegmentData({ mode: 'land', countries: ['ESP'] }), { mode: 'land', country: 'ESP' });
  assert.deepEqual(formatSegmentData({ mode: 'land', countries: ['ESP', 'PRT'] }), { mode: 'land', countries: ['ESP', 'PRT'] });
  assert.deepEqual(formatSegmentData({ mode: 'ferry', countries: ['ESP'] }), { mode: 'ferry', countries: ['ESP'] });
  graph.nodes.find(n => n.data.connections.length).data.connections[0].direction = 'wrong';
  assert.throws(() => validateGraph(graph), /direction/);
});

test('write operations require a project and explicit execute', () => {
  assert.throws(() => parseArgs(['--execute']), /project/);
  assert.throws(() => parseArgs(['--overwrite']), /execute/);
  assert.equal(parseArgs([]).execute, false);
});
