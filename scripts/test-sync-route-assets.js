'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { syncRouteAssets, sha256 } = require('./sync-route-assets')

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-assets-test-'))
  fs.mkdirSync(path.join(dir, 'public'))
  return dir
}
function writeExport(dir, data) {
  const file = path.join(dir, 'routes.pmtiles')
  fs.writeFileSync(file, data)
  const hash = sha256(file)
  for (const suffix of ['.tracks.json', '.graph.json']) fs.writeFileSync(file + suffix, JSON.stringify({ archive_sha256: hash }))
  return hash
}

test('copies a consistent export and preserves an identical rerun', () => {
  const dir = setup()
  try {
    const hash = writeExport(dir, 'new archive')
    const message = syncRouteAssets(dir)
    assert.match(message, /Updated/)
    const target = path.join(dir, 'public', 'routes.pmtiles')
    assert.equal(sha256(target), hash)
    for (const suffix of ['.tracks.json', '.graph.json']) assert.equal(JSON.parse(fs.readFileSync(target + suffix)).archive_sha256, hash)
    assert.match(syncRouteAssets(dir), /up to date/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('rejects mismatched sidecars before replacing any public files', () => {
  const dir = setup()
  try {
    writeExport(dir, 'new archive')
    const target = path.join(dir, 'public', 'routes.pmtiles')
    fs.writeFileSync(target, 'old archive')
    fs.utimesSync(target, 1, 1)
    fs.writeFileSync(path.join(dir, 'routes.pmtiles.graph.json'), JSON.stringify({ archive_sha256: 'wrong' }))
    assert.throws(() => syncRouteAssets(dir), /does not match/)
    assert.equal(fs.readFileSync(target, 'utf8'), 'old archive')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('repairs a stale public companion even if its timestamp is newer', () => {
  const dir = setup()
  try {
    const hash = writeExport(dir, 'archive')
    syncRouteAssets(dir)
    const graph = path.join(dir, 'public', 'routes.pmtiles.graph.json')
    fs.writeFileSync(graph, JSON.stringify({ archive_sha256: 'old' }))
    fs.utimesSync(graph, new Date(Date.now() + 10000), new Date(Date.now() + 10000))
    assert.match(syncRouteAssets(dir), /Updated/)
    assert.equal(JSON.parse(fs.readFileSync(graph)).archive_sha256, hash)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('does not replace a newer archive already in public', () => {
  const dir = setup()
  try {
    writeExport(dir, 'old root archive')
    fs.utimesSync(path.join(dir, 'routes.pmtiles'), 1, 1)
    const target = path.join(dir, 'public', 'routes.pmtiles')
    fs.writeFileSync(target, 'new public archive')
    assert.match(syncRouteAssets(dir), /public.*newer/)
    assert.equal(fs.readFileSync(target, 'utf8'), 'new public archive')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('copies matching indexed geometry and updates an older graph for the same archive', () => {
  const dir = setup()
  try {
    const hash = writeExport(dir, 'archive')
    syncRouteAssets(dir)
    const graphPath = path.join(dir, 'routes.pmtiles.graph.json')
    const geometryPath = path.join(dir, 'routes.pmtiles.geometry')
    fs.writeFileSync(geometryPath, 'geometry records')
    const geometryHash = sha256(geometryPath)
    fs.writeFileSync(graphPath, JSON.stringify({ archive_sha256: hash, geometry_sha256: geometryHash }))
    const publicGraph = path.join(dir, 'public', 'routes.pmtiles.graph.json')
    fs.utimesSync(publicGraph, new Date(Date.now() + 10000), new Date(Date.now() + 10000))
    assert.match(syncRouteAssets(dir), /Updated/)
    assert.equal(JSON.parse(fs.readFileSync(publicGraph)).geometry_sha256, geometryHash)
    assert.equal(sha256(path.join(dir, 'public', 'routes.pmtiles.geometry')), geometryHash)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('rejects missing or mismatched geometry before changing public assets', () => {
  const dir = setup()
  try {
    const hash = writeExport(dir, 'archive')
    const graph = path.join(dir, 'routes.pmtiles.graph.json')
    fs.writeFileSync(graph, JSON.stringify({ archive_sha256: hash, geometry_sha256: 'not-a-match' }))
    assert.throws(() => syncRouteAssets(dir), /Missing.*geometry/)
    const geometry = path.join(dir, 'routes.pmtiles.geometry')
    fs.writeFileSync(geometry, 'wrong geometry')
    assert.throws(() => syncRouteAssets(dir), /does not match the route graph/)
    assert.equal(fs.existsSync(path.join(dir, 'public', 'routes.pmtiles')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
