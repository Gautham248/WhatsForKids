// Generates backend/src/db/types.ts (the Kysely table types) from a migrated database. Read-only: it never writes to
// the database. Refuses a database with pending migrations, so the types always describe the committed migrations.
//
//   npm -w backend run db:codegen               regenerate src/db/types.ts
//   npm -w backend run db:codegen -- --check    fail if src/db/types.ts differs from the database (CI)
//
// Options live in backend/.kysely-codegenrc.json. DATABASE_URL_OWNER (else DATABASE_URL) comes from the environment or backend/.env:
// the owner sees every table, the app role only those granted to it.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { assertFullyMigrated, BACKEND_DIR } from '../src/db/migrations';

const envSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// URL')
});

const main = async () => {
  const envFile = join(BACKEND_DIR, '.env');
  if (!process.env.DATABASE_URL_OWNER && !process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
  const { DATABASE_URL } = envSchema.parse({ ...process.env, DATABASE_URL: process.env.DATABASE_URL_OWNER ?? process.env.DATABASE_URL });
  await assertFullyMigrated(DATABASE_URL);
  const check = process.argv.includes('--check');
  const result = spawnSync('kysely-codegen', ['--url', DATABASE_URL, ...(check ? ['--verify'] : [])], {
    cwd: BACKEND_DIR,
    stdio: 'inherit'
  });
  if (result.status !== 0) throw new Error(check ? 'src/db/types.ts is out of date: run db:codegen' : 'codegen failed');
  console.info(`[codegen]: ${check ? 'src/db/types.ts is up to date' : 'wrote src/db/types.ts'}`);
};

main().catch((err: unknown) => {
  console.error(`[codegen]: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
