import path from 'node:path';
import type { NextConfig } from 'next';

// Standalone output for the Docker image; files outside backend/ (packages/core) are traced from the repo root
// (plan 2.4). The backend serves API routes only in M1.
const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '..'),
  poweredByHeader: false,
  reactStrictMode: true,
  // The tests import apps/demo, which is not in the web image; tsconfig.json (with tests) is checked by `typecheck`.
  typescript: { tsconfigPath: 'tsconfig.build.json' }
};

export default nextConfig;
