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

/** Copy the newest complete root export to public without mixing archive versions. */
function syncRouteAssets(root = process.cwd()) {
  const source = path.join(root, 'routes.pmtiles')
  const publicDir = path.join(root, 'public')
  const target = path.join(publicDir, 'routes.pmtiles')
  if (!fs.existsSync(source)) return 'No root routes.pmtiles; using the existing public archive.'
  const sourceHash = sha256(source)
  const targetExists = fs.existsSync(target)
  const targetHash = targetExists ? sha256(target) : null
  if (targetExists && sourceHash !== targetHash && fs.statSync(source).mtimeMs <= fs.statSync(target).mtimeMs) {
    return 'The public routes.pmtiles is newer than the root export; keeping the public archive.'
  }
  const graphFile = source + '.graph.json'
  if (!fs.existsSync(graphFile)) throw new Error(`Missing ${path.basename(graphFile)}; export the archive and both companion files together.`)
  const sourceGraph = JSON.parse(fs.readFileSync(graphFile, 'utf8'))
  const suffixes = ['', '.tracks.json', '.graph.json', ...(sourceGraph.geometry_sha256 ? ['.geometry'] : [])]
  const paths = suffixes.map(suffix => ({ source: source + suffix, target: target + suffix }))
  for (const item of paths.slice(1)) {
    if (!fs.existsSync(item.source)) throw new Error(`Missing ${path.basename(item.source)}; export the archive and both companion files together.`)
    if (item.source.endsWith('.geometry')) {
      if (sha256(item.source) !== sourceGraph.geometry_sha256) throw new Error(`${path.basename(item.source)} does not match the route graph; regenerate the export.`)
      continue
    }
    const data = JSON.parse(fs.readFileSync(item.source, 'utf8'))
    if (data.archive_sha256 !== sourceHash) throw new Error(`${path.basename(item.source)} does not match routes.pmtiles; regenerate the export.`)
  }
  const changes = paths.filter((item, index) => {
    if (!fs.existsSync(item.target)) return true
    if (index === 0) return sourceHash !== targetHash
    if (item.source.endsWith('.geometry')) return sha256(item.target) !== sourceGraph.geometry_sha256
    const targetContent = fs.readFileSync(item.target)
    try {
      const targetData = JSON.parse(targetContent.toString('utf8'))
      if (targetData.archive_sha256 !== sourceHash) return true
      if (item.source.endsWith('.graph.json') && sourceGraph.geometry_sha256 && targetData.geometry_sha256 !== sourceGraph.geometry_sha256) return true
    } catch (_) { return true }
    // A newer generated companion can add metadata even if the archive is identical.
    return !fs.readFileSync(item.source).equals(targetContent) &&
      (sourceHash !== targetHash || fs.statSync(item.source).mtimeMs > fs.statSync(item.target).mtimeMs)
  })
  if (!changes.length) return 'Route archive and companion files are up to date.'
  fs.mkdirSync(publicDir, { recursive: true })
  const staging = fs.mkdtempSync(path.join(publicDir, '.routes-sync-'))
  try {
    for (const item of changes) {
      item.staged = path.join(staging, path.basename(item.target))
      fs.copyFileSync(item.source, item.staged)
    }
    const stagedArchive = changes.find(item => item.target === target)
    if (stagedArchive && sha256(stagedArchive.staged) !== sourceHash) throw new Error('Route archive changed while it was being copied; retry.')
    for (const item of changes.filter(item => item.target !== target)) {
      if (item.source.endsWith('.geometry')) {
        if (sha256(item.staged) !== sourceGraph.geometry_sha256) throw new Error('Route geometry changed while it was being copied; retry.')
        continue
      }
      const data = JSON.parse(fs.readFileSync(item.staged, 'utf8'))
      if (data.archive_sha256 !== sourceHash) throw new Error('Route companion changed while it was being copied; retry.')
    }
    // Install the archive last, after the matching graph and track index.
    changes.sort((a, b) => Number(a.target === target) - Number(b.target === target))
    for (const item of changes) fs.renameSync(item.staged, item.target)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
  return `Updated public route assets: ${changes.map(item => path.basename(item.target)).join(', ')}`
}

if (require.main === module) {
  try { console.log(syncRouteAssets()) }
  catch (error) { console.error(`Route asset sync failed: ${error.message}`); process.exitCode = 1 }
}
module.exports = { syncRouteAssets, sha256 }
