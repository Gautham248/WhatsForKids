// Loads the demo catalogue (hand-made plus synthetic) into a freshly migrated dev, CI or staging database.
// Refuses production, an unnamed database and a database that already has brands or products.
//
//   npm -w backend run db:load-demo                              demo dates relative to now
//   npm -w backend run db:load-demo -- --base 2026-12-01T06:30:00Z   demo dates relative to a fixed instant
//   npm -w backend run db:load-demo -- --no-synthetic             hand-made catalogue only
//
// DATABASE_URL and WFK_ENV come from the environment or backend/.env.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeSeed } from '@wfk/core/demo-data/seed';
import { z } from 'zod';
import { createDb } from '../src/db/client';
import { BACKEND_DIR } from '../src/db/migrations';
import { loadDemoData } from '../src/demo-data/load';

const envSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// URL'),
  WFK_ENV: z.enum(['dev', 'ci', 'staging'], { error: 'WFK_ENV must be dev, ci or staging to load demo data' })
});

const parseArgs = (argv: string[]) => {
  const i = argv.indexOf('--base');
  const base = i >= 0 ? z.iso.datetime({ offset: true }).parse(argv[i + 1]) : undefined;
  return { base: base ? new Date(base) : new Date(), synthetic: !argv.includes('--no-synthetic') };
};

const main = async () => {
  const envFile = join(BACKEND_DIR, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const { DATABASE_URL } = envSchema.parse(process.env);
  const { base, synthetic } = parseArgs(process.argv.slice(2));
  const { db, close } = createDb({ databaseUrl: DATABASE_URL, maxConnections: 1, statementTimeoutMs: 60_000, applicationName: 'wfk-load-demo' });
  try {
    const report = await loadDemoData(db, makeSeed(base, { synthetic }));
    console.info(`[load-demo]: loaded demo data based on ${base.toISOString()}${synthetic ? ' with' : ' without'} the synthetic catalogue`);
    for (const [table, n] of Object.entries(report.rows)) console.info(`[load-demo]:   ${table.padEnd(20)} ${n}`);
    console.info(`[load-demo]: skipped ${report.skipped.length} product(s): ${report.skipped.map((s) => `${s.legacyRef} (${s.why})`).join(', ') || 'none'}`);
    console.info(`[load-demo]: ${report.publishedWith.length} product(s) needed temporary values to pass the gate:`);
    for (const p of report.publishedWith) console.info(`[load-demo]:   ${p.legacyRef}: ${p.temporary.join(', ')}`);
  } finally {
    await close();
  }
};

main().catch((err: unknown) => {
  console.error(`[load-demo]: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
