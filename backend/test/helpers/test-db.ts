// Throwaway databases for the schema tests. The global setup migrates TEMPLATE_DB once per run; every test file
// copies it into its own wfk_test_<random> database and drops that copy when it finishes. Only databases whose
// names start with wfk_test_ are ever created or dropped, and only on a local server.

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import { BACKEND_DIR } from '../../src/db/migrations';

export const TEST_DB_PREFIX = 'wfk_test_';
export const TEMPLATE_DB = `${TEST_DB_PREFIX}template`;
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
const DB_NAME = /^wfk_test_[a-z0-9_]+$/;

export type Env = 'dev' | 'ci' | 'staging' | 'production';

export type TestDb = {
  name: string;
  url: string;
  client: pg.Client;
  drop: () => Promise<void>;
};

/** URL of `database` on the test server: TEST_DATABASE_URL, else DATABASE_URL (environment or backend/.env). */
export const serverUrl = (database: string): string => {
  const envFile = join(BACKEND_DIR, '.env');
  if (!process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL && existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  const raw = z
    .string({ error: 'set TEST_DATABASE_URL or DATABASE_URL (see backend/.env.example)' })
    .regex(/^postgres(ql)?:\/\//, 'the test database URL must be a postgres:// URL')
    .parse(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL);
  const url = new URL(raw);
  if (!LOCAL_HOSTS.includes(url.hostname)) {
    throw new Error(`[test:schema]: refusing to create test databases on "${url.hostname}"; use a local server`);
  }
  url.pathname = `/${database}`;
  return url.toString();
};

const quoted = (name: string) => {
  if (!DB_NAME.test(name)) throw new Error(`[test:schema]: "${name}" is not a test database name`);
  return `"${name}"`;
};

/** Runs `fn` with a connection to the server's maintenance database. */
export const withServer = async <T>(fn: (c: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: serverUrl('postgres') });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
};

export const dropDatabase = async (c: pg.Client, name: string) => {
  await c.query(`DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** CREATE DATABASE fails with 55006 while another session is copying the same template; try again briefly. */
const createDatabase = async (c: pg.Client, name: string, template: string) => {
  const source = template === 'template0' ? 'template0' : quoted(template);
  for (let attempt = 1; ; attempt++) {
    try {
      await c.query(`CREATE DATABASE ${quoted(name)} TEMPLATE ${source}`);
      return;
    } catch (err) {
      if (attempt >= 10 || (err as { code?: string }).code !== '55006') throw err;
      await sleep(100 * attempt);
    }
  }
};

/**
 * A new database copied from the migrated template (or empty, from template0). With `env`, the deployment_env row
 * is written; without it the database has no environment, which the synthetic guard treats as production.
 */
export const createTestDb = async ({
  env,
  empty = false
}: { env?: Env; empty?: boolean } = {}): Promise<TestDb> => {
  const name = `${TEST_DB_PREFIX}${randomBytes(6).toString('hex')}`;
  await withServer((c) => createDatabase(c, name, empty ? 'template0' : TEMPLATE_DB));
  const url = serverUrl(name);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  if (env) await client.query('INSERT INTO deployment_env (env) VALUES ($1)', [env]);
  return {
    name,
    url,
    client,
    drop: async () => {
      await client.end();
      await withServer((c) => dropDatabase(c, name));
    }
  };
};

export type PgError = { code: string; message: string };

const toPgError = (err: unknown): PgError => ({
  code: z.object({ code: z.string() }).safeParse(err).data?.code ?? '',
  message: err instanceof Error ? err.message : String(err)
});

/**
 * Runs one statement that must fail, and returns its error. Use inside a transaction: the statement runs in a
 * savepoint, so the transaction stays usable afterwards. Throws if the statement succeeds.
 */
export const rejection = async (c: pg.Client, sql: string, params: unknown[] = []): Promise<PgError> => {
  await c.query('SAVEPOINT expect_rejection');
  try {
    await c.query(sql, params);
  } catch (err) {
    await c.query('ROLLBACK TO SAVEPOINT expect_rejection');
    return toPgError(err);
  }
  await c.query('RELEASE SAVEPOINT expect_rejection');
  throw new Error(`expected the statement to be rejected, but it succeeded: ${sql}`);
};

/** Postgres error codes the schema raises. */
export const PG = {
  CHECK_VIOLATION: '23514',
  FOREIGN_KEY_VIOLATION: '23503',
  RAISE_EXCEPTION: 'P0001',
  UNIQUE_VIOLATION: '23505'
} as const;
