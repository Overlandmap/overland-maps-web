/** @type {import('next').NextConfig} */
// Read base path from environment variable
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

const nextConfig = {
  output: 'export',
  distDir: 'out',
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
}

module.exports = nextConfig
