import { defineConfig } from 'vitest/config';

// test:api runs the route handlers in-process (no server) against real Postgres, plus the unit tests of the
// backend modules that need no database. '@' is the backend folder, as in tsconfig.json.
export default defineConfig({
  resolve: { alias: { '@': import.meta.dirname } },
  test: {
    include: ['test/unit/**/*.spec.ts', 'test/api/**/*.spec.ts', 'test/csv/**/*.spec.ts', 'test/worker/**/*.spec.ts', 'test/privacy/**/*.spec.ts', 'test/security/**/*.spec.ts'],
    globalSetup: ['test/helpers/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000
  }
});
