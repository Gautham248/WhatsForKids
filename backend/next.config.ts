import path from 'node:path';
import type { NextConfig } from 'next';

// Standalone output for the Docker image; files outside backend/ (packages/core) are traced from the repo root
// (plan 2.4). The backend serves API routes only in M1.
const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '..'),
  poweredByHeader: false,
  reactStrictMode: true
};

export default nextConfig;
