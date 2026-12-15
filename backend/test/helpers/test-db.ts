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

/** The role the app connects as (migration 0022, plans/m2-plan.md 5.1). */
export const APP_ROLE = 'wfk_app';
export type Role = 'app' | 'owner';

export type TestDb = {
  name: string;
  /** URL for the role the client uses (`as`, default the app role). */
  url: string;
  /** URL for the migration user, which owns the schema. */
  ownerUrl: string;
  client: pg.Client;
  drop: () => Promise<void>;
};

const loadEnv = () => {
  const envFile = join(BACKEND_DIR, '.env');
  if (!process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL && existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
};

const localUrl = (raw: string | undefined, label: string, database: string): string => {
  const url = new URL(
    z
      .string({ error: `set ${label} (see backend/.env.example)` })
      .regex(/^postgres(ql)?:\/\//, 'the test database URL must be a postgres:// URL')
      .parse(raw)
  );
  if (!LOCAL_HOSTS.includes(url.hostname)) {
    throw new Error(`[test:schema]: refusing to create test databases on "${url.hostname}"; use a local server`);
  }
  url.pathname = `/${database}`;
  return url.toString();
};

/**
 * URL of `database` on the test server as the migration user: TEST_DATABASE_URL, else DATABASE_URL_OWNER, else
 * DATABASE_URL (environment or backend/.env). Test databases are created, migrated and dropped only with this.
 */
export const serverUrl = (database: string): string => {
  loadEnv();
  return localUrl(
    process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL_OWNER ?? process.env.DATABASE_URL,
    'TEST_DATABASE_URL, DATABASE_URL_OWNER or DATABASE_URL',
    database
  );
};

/**
 * URL of `database` as wfk_app: TEST_APP_DATABASE_URL, else DATABASE_URL when DATABASE_URL_OWNER is also set (the
 * app's own URL after the role split). Same server as serverUrl.
 */
export const appUrl = (database: string): string => {
  loadEnv();
  const raw =
    process.env.TEST_APP_DATABASE_URL ?? (process.env.DATABASE_URL_OWNER ? process.env.DATABASE_URL : undefined);
  const url = localUrl(raw, `TEST_APP_DATABASE_URL, or DATABASE_URL as ${APP_ROLE} with DATABASE_URL_OWNER`, database);
  if (decodeURIComponent(new URL(url).username) !== APP_ROLE) {
    throw new Error(`[test:schema]: the app test URL must connect as ${APP_ROLE}`);
  }
  if (new URL(url).host !== new URL(serverUrl(database)).host) {
    throw new Error('[test:schema]: the app and owner test URLs must point at the same server');
  }
  return url;
};

/**
 * Creates wfk_app on the local test server if it is missing, with the password from the app URL. Production and
 * staging create it by hand (docs/runbooks/deploy.md); this runs only against the local servers serverUrl allows.
 */
export const ensureAppRole = () =>
  withServer(async (c) => {
    const { rows } = await c.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [APP_ROLE]);
    if (rows.length) return;
    const password = decodeURIComponent(new URL(appUrl('postgres')).password);
    if (!password) throw new Error(`[test:schema]: the app test URL has no password for ${APP_ROLE}`);
    const quotedPassword = `'${password.replaceAll("'", "''")}'`;
    await c.query(`CREATE ROLE ${APP_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ${quotedPassword}`);
  });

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
 * The client connects as wfk_app unless `as: 'owner'` is given; a suite that needs the owner says why.
 */
export const createTestDb = async ({
  env,
  empty = false,
  as = 'app'
}: { env?: Env; empty?: boolean; as?: Role } = {}): Promise<TestDb> => {
  const name = `${TEST_DB_PREFIX}${randomBytes(6).toString('hex')}`;
  await withServer((c) => createDatabase(c, name, empty ? 'template0' : TEMPLATE_DB));
  const ownerUrl = serverUrl(name);
  // deployment_env is read-only for the app (0022): db:init names the environment as the migration user.
  if (env) {
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      await owner.query('INSERT INTO deployment_env (env) VALUES ($1)', [env]);
    } finally {
      await owner.end();
    }
  }
  const url = as === 'owner' ? ownerUrl : appUrl(name);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return {
    name,
    url,
    ownerUrl,
    client,
    drop: async () => {
      await client.end();
      await withServer((c) => dropDatabase(c, name));
    }
  };
};

/**
 * Runs `fn` with a separate connection as the migration user, for test setup the app role is not allowed to do
 * (DDL, disabling a trigger to simulate a bypass, writing deployment_env). With `rollback`, `fn` runs in a
 * transaction that is always rolled back.
 */
export const withOwner = async <T>(db: TestDb, fn: (c: pg.Client) => Promise<T>, { rollback = false } = {}): Promise<T> => {
  const c = new pg.Client({ connectionString: db.ownerUrl });
  await c.connect();
  try {
    if (!rollback) return await fn(c);
    await c.query('BEGIN');
    try {
      return await fn(c);
    } finally {
      await c.query('ROLLBACK');
    }
  } finally {
    await c.end();
  }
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
  INSUFFICIENT_PRIVILEGE: '42501',
  FOREIGN_KEY_VIOLATION: '23503',
  RAISE_EXCEPTION: 'P0001',
  UNIQUE_VIOLATION: '23505'
} as const;
