// Writes docs/docs/schema.sql: a schema-only pg_dump of a database migrated with every migration file (plan PD13).
// Read-only: it never writes to the database. Refuses a database with pending migrations, and a pg_dump or server
// that is not Postgres 16, because other versions write different SQL for the same schema.
//
//   npm -w backend run db:dump-schema               regenerate docs/docs/schema.sql
//   npm -w backend run db:dump-schema -- --check    fail if docs/docs/schema.sql differs from the database (CI)
//
// DATABASE_URL_OWNER (else DATABASE_URL) comes from the environment or backend/.env:
// the owner sees every table, the app role only those granted to it. PG_DUMP is the path of a pg_dump 16 binary (default:
// pg_dump on the PATH; on macOS with Homebrew, /opt/homebrew/opt/postgresql@16/bin/pg_dump).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import { assertFullyMigrated, BACKEND_DIR, MIGRATIONS_TABLE } from '../src/db/migrations';
import { normaliseSchemaDump } from '../src/db/schema-dump';

const SCHEMA_FILE = join(BACKEND_DIR, '..', 'docs', 'docs', 'schema.sql');
const MAJOR = 16;

const envSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// URL'),
  PG_DUMP: z.string().min(1).default('pg_dump')
});

const serverMajor = async (databaseUrl: string) => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ v: string }>(`SELECT current_setting('server_version_num') AS v`);
    return Math.floor(Number(rows[0]?.v) / 10_000);
  } finally {
    await client.end();
  }
};

const main = async () => {
  const envFile = join(BACKEND_DIR, '.env');
  if (!process.env.DATABASE_URL_OWNER && !process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
  const { DATABASE_URL, PG_DUMP } = envSchema.parse({ ...process.env, DATABASE_URL: process.env.DATABASE_URL_OWNER ?? process.env.DATABASE_URL });
  await assertFullyMigrated(DATABASE_URL);
  if ((await serverMajor(DATABASE_URL)) !== MAJOR) throw new Error(`the database is not Postgres ${MAJOR}`);
  const version = spawnSync(PG_DUMP, ['--version'], { encoding: 'utf8' });
  if (version.status !== 0 || !new RegExp(`\\(PostgreSQL\\) ${MAJOR}\\.`).test(version.stdout)) {
    throw new Error(`${PG_DUMP} is not pg_dump ${MAJOR} (${(version.stdout || String(version.error ?? '')).trim()}); set PG_DUMP`);
  }
  // The URL goes in the environment, not on the command line, so it never shows in a process list.
  const url = new URL(DATABASE_URL);
  const dump = spawnSync(
    PG_DUMP,
    ['--schema-only', '--no-owner', '--no-privileges', `--exclude-table=public.${MIGRATIONS_TABLE}*`, '--schema=public'],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        PGHOST: url.hostname,
        PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
        PGDATABASE: url.pathname.replace(/^\//, '')
      }
    }
  );
  if (dump.status !== 0) throw new Error(`pg_dump failed: ${dump.stderr.trim().split('\n')[0] ?? ''}`);
  const fresh = normaliseSchemaDump(dump.stdout);

  if (process.argv.includes('--check')) {
    const current = existsSync(SCHEMA_FILE) ? readFileSync(SCHEMA_FILE, 'utf8') : '';
    if (current !== fresh) {
      const a = current.split('\n');
      const b = fresh.split('\n');
      const at = b.findIndex((line, i) => line !== a[i]);
      throw new Error(`docs/docs/schema.sql is out of date (first difference at line ${at + 1}): run db:dump-schema`);
    }
    console.info('[dump-schema]: docs/docs/schema.sql is up to date');
    return;
  }
  writeFileSync(SCHEMA_FILE, fresh);
  console.info(`[dump-schema]: wrote docs/docs/schema.sql (${fresh.split('\n').length} lines)`);
};

main().catch((err: unknown) => {
  console.error(`[dump-schema]: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
