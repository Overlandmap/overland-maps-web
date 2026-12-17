const { test } = require('node:test')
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

const publicArchive = dir => path.join(dir, 'public', 'routes.pmtiles')

test('copies the companion files but never the archive, and a rerun changes nothing', () => {
  const dir = setup()
  try {
    const hash = writeExport(dir, 'new archive')
    assert.match(syncRouteAssets(dir), /Updated/)
    assert.equal(fs.existsSync(publicArchive(dir)), false, 'The archive is served from overlanding.io')
    for (const suffix of ['.tracks.json', '.graph.json']) {
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'public', 'routes.pmtiles' + suffix))).archive_sha256, hash)
    }
    assert.match(syncRouteAssets(dir), /up to date/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('removes an archive copy that an earlier sync left in public', () => {
  const dir = setup()
  try {
    writeExport(dir, 'archive')
    fs.writeFileSync(publicArchive(dir), 'stale copy')
    assert.match(syncRouteAssets(dir), /removed/)
    assert.equal(fs.existsSync(publicArchive(dir)), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('rejects mismatched sidecars before changing any public files', () => {
  const dir = setup()
  try {
    writeExport(dir, 'new archive')
    const target = path.join(dir, 'public', 'routes.pmtiles.graph.json')
    fs.writeFileSync(target, 'old graph')
    fs.utimesSync(target, 1, 1)
    fs.writeFileSync(path.join(dir, 'routes.pmtiles.graph.json'), JSON.stringify({ archive_sha256: 'wrong' }))
    assert.throws(() => syncRouteAssets(dir), /does not match/)
    assert.equal(fs.readFileSync(target, 'utf8'), 'old graph')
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

test('updates an older graph for the same archive but never copies the geometry', () => {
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
    assert.equal(fs.existsSync(path.join(dir, 'public', 'routes.pmtiles.geometry')), false, 'The geometry is served from overlanding.io')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('removes a geometry copy that an earlier sync left in public', () => {
  const dir = setup()
  try {
    const hash = writeExport(dir, 'archive')
    const geometryPath = path.join(dir, 'routes.pmtiles.geometry')
    fs.writeFileSync(geometryPath, 'geometry records')
    fs.writeFileSync(path.join(dir, 'routes.pmtiles.graph.json'), JSON.stringify({ archive_sha256: hash, geometry_sha256: sha256(geometryPath) }))
    fs.writeFileSync(path.join(dir, 'public', 'routes.pmtiles.geometry'), 'stale copy')
    assert.match(syncRouteAssets(dir), /removed/)
    assert.equal(fs.existsSync(path.join(dir, 'public', 'routes.pmtiles.geometry')), false)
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
    assert.equal(fs.existsSync(path.join(dir, 'public', 'routes.pmtiles.graph.json')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
