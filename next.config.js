/** @type {import('next').NextConfig} */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Read base path from environment variable
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

// Webpack can emit the same chunk-ID set in different orders across builds.
class StableChunkIdOrderPlugin {
  apply(compiler) {
    compiler.hooks.compilation.tap('StableChunkIdOrderPlugin', (compilation) => {
      compilation.hooks.afterOptimizeChunkIds.tap('StableChunkIdOrderPlugin', () => {
        for (const chunk of compilation.chunks) {
          if (Array.isArray(chunk.ids)) {
            chunk.ids.sort((a, b) => {
              const left = String(a)
              const right = String(b)
              return left < right ? -1 : left > right ? 1 : 0
            })
          }
        }
      })
    })
  }
}

const nextConfig = {
  output: 'export',
  trailingSlash: true,
  images: {
    unoptimized: true
  },
  // Enable relative paths for subdirectory deployment
  assetPrefix: basePath,
  basePath: basePath,
  
  // Keep exported pages stable across rebuilds. Hashed assets still change
  // when their contents change.
  generateBuildId: async () => 'overlanding-maps',
  webpack: (config, { dev, isServer }) => {
    if (!dev && !isServer) {
      config.plugins.push(new StableChunkIdOrderPlugin())
    }

    return config
  },
}

module.exports = nextConfig
