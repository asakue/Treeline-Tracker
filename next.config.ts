import type { NextConfig } from 'next';
import path from 'path';
import packageJson from './package.json';

const nextConfig: NextConfig = {
  // Version shown by /api/health; `npm_package_version` is not available in a serverless runtime.
  env: { NEXT_PUBLIC_APP_VERSION: packageJson.version },
  transpilePackages: ['@treeline/lora-mesh'],
  // Argon2id ships as an optional native binary: keep it external so Next does not try to bundle it.
  // When it cannot be loaded, password hashing transparently falls back to scrypt.
  serverExternalPackages: ['argon2'],
  outputFileTracingRoot: path.join(__dirname),
  output: 'standalone',
  typescript: {
    ignoreBuildErrors: false,
  },
  eslint: {
    ignoreDuringBuilds: false,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
    ],
  },
  webpack: (config, { isServer }) => {
    //  is an optional native module loaded dynamically; never let webpack try to bundle it.
    if (isServer) {
      config.externals = [...(config.externals ?? []), 'argon2'];
    }
    return config;
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains; preload',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(self), serial=(self), bluetooth=(self)',
          },
          {
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              process.env.NODE_ENV === 'production'
                ? "script-src 'self' 'unsafe-inline'"
                : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
              "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://*.tile.opentopomap.org https://tile.opentopomap.org https://*.opentopomap.org https://*.tile-cyclosm.openstreetmap.fr https://*.openstreetmap.fr https://*.basemaps.cartocdn.com https://cdnjs.cloudflare.com https://unpkg.com",
              "connect-src 'self' ws: wss: https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://*.tile.opentopomap.org https://tile.opentopomap.org https://*.opentopomap.org https://*.tile-cyclosm.openstreetmap.fr https://*.openstreetmap.fr https://*.basemaps.cartocdn.com https://routing.openstreetmap.de https://router.project-osrm.org https://brouter.de https://api.open-meteo.com https://generativelanguage.googleapis.com",
              "worker-src 'self' blob:",
              "font-src 'self' data: https://fonts.gstatic.com",
              "object-src 'none'",
              "base-uri 'self'",
            ].join('; '),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
