import { defineConfig } from 'vitest/config';

// test:schema runs against real Postgres (see test/helpers/test-db.ts). Each file gets its own database.
export default defineConfig({
  test: {
    include: ['test/schema/**/*.spec.ts'],
    globalSetup: ['test/helpers/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000
  }
});
