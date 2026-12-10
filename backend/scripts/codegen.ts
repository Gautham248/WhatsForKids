// Generates backend/src/db/types.ts (the Kysely table types) from a migrated database. Read-only: it never writes to
// the database. Refuses a database with pending migrations, so the types always describe the committed migrations.
//
//   npm -w backend run db:codegen               regenerate src/db/types.ts
//   npm -w backend run db:codegen -- --check    fail if src/db/types.ts differs from the database (CI)
//
// Options live in backend/.kysely-codegenrc.json. DATABASE_URL comes from the environment or backend/.env.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import { BACKEND_DIR, migrationFiles, MIGRATIONS_TABLE } from '../src/db/migrations';

const envSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// URL')
});

const assertFullyMigrated = async (databaseUrl: string) => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ name: string }>(`SELECT name FROM ${MIGRATIONS_TABLE} ORDER BY name`);
    const applied = rows.map((r) => r.name);
    const expected = migrationFiles().map((f) => f.replace(/\.sql$/, ''));
    if (JSON.stringify(applied) !== JSON.stringify(expected)) {
      const pending = expected.filter((m) => !applied.includes(m));
      const unknown = applied.filter((m) => !expected.includes(m));
      throw new Error(
        `the database does not match the migration files (pending: ${pending.join(', ') || 'none'}; ` +
          `not in this branch: ${unknown.join(', ') || 'none'}). Run db:migrate first.`
      );
    }
  } finally {
    await client.end();
  }
};

const main = async () => {
  const envFile = join(BACKEND_DIR, '.env');
  if (!process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
  const { DATABASE_URL } = envSchema.parse(process.env);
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
