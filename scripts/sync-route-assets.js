#!/usr/bin/env node
'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

function sha256(file) {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let count
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count))
  } finally { fs.closeSync(fd) }
  return hash.digest('hex')
}

/**
 * Copy the route graph and track index from the root export to public, after checking every file
 * against the root routes.pmtiles and the graph's geometry digest. The archive and the geometry
 * are served from overlanding.io (NEXT_PUBLIC_ROUTES_GEOMETRY_URL), so they are never copied into
 * public; copies left there by an earlier sync are removed.
 */
function syncRouteAssets(root = process.cwd()) {
  const source = path.join(root, 'routes.pmtiles')
  const publicDir = path.join(root, 'public')
  const publicArchive = path.join(publicDir, 'routes.pmtiles')
  const publicGeometry = publicArchive + '.geometry'
  if (!fs.existsSync(source)) return 'No root routes.pmtiles; using the existing public companion files.'
  const sourceHash = sha256(source)
  const graphFile = source + '.graph.json'
  if (!fs.existsSync(graphFile)) throw new Error(`Missing ${path.basename(graphFile)}; export the archive and both companion files together.`)
  const sourceGraph = JSON.parse(fs.readFileSync(graphFile, 'utf8'))
  const suffixes = ['.tracks.json', '.graph.json', ...(sourceGraph.geometry_sha256 ? ['.geometry'] : [])]
  const sources = suffixes.map(suffix => ({ source: source + suffix, target: publicArchive + suffix }))
  for (const item of sources) {
    if (!fs.existsSync(item.source)) throw new Error(`Missing ${path.basename(item.source)}; export the archive and both companion files together.`)
    if (item.source.endsWith('.geometry')) {
      if (sha256(item.source) !== sourceGraph.geometry_sha256) throw new Error(`${path.basename(item.source)} does not match the route graph; regenerate the export.`)
      continue
    }
    const data = JSON.parse(fs.readFileSync(item.source, 'utf8'))
    if (data.archive_sha256 !== sourceHash) throw new Error(`${path.basename(item.source)} does not match routes.pmtiles; regenerate the export.`)
  }
  // Only the small companions are copied. The geometry is validated above but not copied.
  const copied = sources.filter(item => !item.source.endsWith('.geometry'))
  const changes = copied.filter(item => {
    if (!fs.existsSync(item.target)) return true
    const targetContent = fs.readFileSync(item.target)
    try {
      const targetData = JSON.parse(targetContent.toString('utf8'))
      if (targetData.archive_sha256 !== sourceHash) return true
      if (item.source.endsWith('.graph.json') && sourceGraph.geometry_sha256 && targetData.geometry_sha256 !== sourceGraph.geometry_sha256) return true
    } catch (_) { return true }
    return !fs.readFileSync(item.source).equals(targetContent)
  })
  const removals = [publicArchive, publicGeometry].filter(file => fs.existsSync(file))
  if (!changes.length && !removals.length) return 'Route companion files are up to date.'
  fs.mkdirSync(publicDir, { recursive: true })
  const staging = fs.mkdtempSync(path.join(publicDir, '.routes-sync-'))
  try {
    for (const item of changes) {
      item.staged = path.join(staging, path.basename(item.target))
      fs.copyFileSync(item.source, item.staged)
    }
    for (const item of changes) {
      const data = JSON.parse(fs.readFileSync(item.staged, 'utf8'))
      if (data.archive_sha256 !== sourceHash) throw new Error('Route companion changed while it was being copied; retry.')
    }
    for (const item of changes) fs.renameSync(item.staged, item.target)
    for (const file of removals) fs.rmSync(file, { force: true })
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
  const updated = changes.map(item => path.basename(item.target))
  if (removals.length) updated.push(`${removals.map(file => path.basename(file)).join(', ')} (removed; served from overlanding.io)`)
  return `Updated public route assets: ${updated.join(', ')}`
}

if (require.main === module) {
  try { console.log(syncRouteAssets()) }
  catch (error) { console.error(`Route asset sync failed: ${error.message}`); process.exitCode = 1 }
}

module.exports = { syncRouteAssets, sha256 }
