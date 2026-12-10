import { defineConfig } from 'vitest/config';

// test:parity runs against real Postgres (see test/helpers/test-db.ts). Each file gets its own database, loaded with demo data.
export default defineConfig({
  test: {
    include: ['test/parity/**/*.spec.ts'],
    globalSetup: ['test/helpers/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000
  }
});
