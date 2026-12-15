// The Postgres pool and the typed Kysely instance. Create one per process (web or worker) and close it on shutdown.
// Kysely only queries: the schema comes from migrations/ (see src/db/migrations.ts), never from Kysely.

import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { log } from '../log';
import type { DB } from './types';

export type Db = Kysely<DB>;

const OID = { DATE: 1082, INTERVAL: 1186 } as const;
const asText = (value: string) => value;

/**
 * Runtime parsing must match the generated types (backend/.kysely-codegenrc.json). A date stays 'YYYY-MM-DD' so it
 * is never shifted by a time zone, and an interval stays text. int8 and numeric stay strings (pg's default), so
 * money in paise and the exchange rate are never rounded by floating point. timestamptz becomes a Date.
 */
const types: pg.CustomTypesConfig = {
  getTypeParser: (oid: number, format?: 'text' | 'binary') =>
    oid === OID.DATE || oid === OID.INTERVAL ? asText : pg.types.getTypeParser(oid, format)
};

export type DbOptions = {
  databaseUrl: string;
  /** Pool size. Web and worker each get their own pool. */
  maxConnections?: number;
  /** Server-side limit for any single statement. */
  statementTimeoutMs?: number;
  /** Shown in pg_stat_activity, e.g. 'wfk-web' or 'wfk-worker'. */
  applicationName?: string;
};

export const createDb = ({
  databaseUrl,
  maxConnections = 10,
  statementTimeoutMs = 5_000,
  applicationName = 'wfk-backend'
}: DbOptions) => {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: maxConnections,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: statementTimeoutMs,
    application_name: applicationName,
    // Every session works in UTC whatever the server default; the India day comes from app_today() only.
    options: '-c TimeZone=UTC',
    types
  });
  // An idle connection dropped by the server must not crash the process. The message never holds query values.
  pool.on('error', (err) => {
    log.error('db', 'idle_connection_error', err);
  });
  const db: Db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool, close: () => db.destroy() };
};
