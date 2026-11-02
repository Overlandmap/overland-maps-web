'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { validateGraph, parseArgs } = require('./upload-routing-graph');

test('validates all stored geometries and graph links', () => {
  const graph = JSON.parse(fs.readFileSync('routing-graph.json', 'utf8'));
  const result = validateGraph(graph);
  assert.equal(result.segments, graph.segments.length);
  assert.equal(result.nodes, graph.nodes.length);
  graph.nodes.find(n => n.data.connections.length).data.connections[0].direction = 'wrong';
  assert.throws(() => validateGraph(graph), /direction/);
});

test('write operations require a project and explicit execute', () => {
  assert.throws(() => parseArgs(['--execute']), /project/);
  assert.throws(() => parseArgs(['--overwrite']), /execute/);
  assert.equal(parseArgs([]).execute, false);
});
