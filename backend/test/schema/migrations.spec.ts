// Migrations roll back cleanly and are never edited after they are recorded (plan section 4.3, items 10 and 11).

import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checksumProblems, migrationFiles, MIGRATIONS_TABLE, runMigrations } from '../../src/db/migrations';
import { createTestDb, type TestDb } from '../helpers/test-db';

/** Everything a migration can create, as text, in a stable order. Stands in for pg_dump --schema-only. */
const schemaOf = async (c: pg.Client) => {
  const query = async (sql: string) => (await c.query(sql)).rows;
  return {
    relations: await query(
      `SELECT c.relname, c.relkind FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'S', 'i')
       ORDER BY 1`
    ),
    columns: await query(
      `SELECT table_name, column_name, ordinal_position, data_type, udt_name, is_nullable, column_default
       FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 3`
    ),
    constraints: await query(
      `SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
       FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`
    ),
    indexes: await query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`),
    views: await query(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public' ORDER BY 1`),
    functions: await query(
      `SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS def
       FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1, 2`
    ),
    triggers: await query(
      `SELECT tgrelid::regclass::text AS tbl, tgname, pg_get_triggerdef(oid) AS def
       FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2`
    ),
    enums: await query(
      `SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder)::text AS labels
       FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
       WHERE t.typnamespace = 'public'::regnamespace GROUP BY 1 ORDER BY 1`
    )
  };
};

let db: TestDb;
beforeAll(async () => {
  // Migrating up and down is DDL: the migration user's job, never the app role's (0022).
  db = await createTestDb({ empty: true, as: 'owner' });
});
afterAll(async () => {
  await db.drop();
});

describe('migrations', () => {
  it('every migration file matches its recorded checksum', () => {
    expect(checksumProblems()).toEqual([]);
  });

  it('migrate up, down to nothing, and up again gives the same schema', async () => {
    const all = migrationFiles().map((f) => f.replace(/\.sql$/, ''));
    expect(await runMigrations({ databaseUrl: db.url, direction: 'up', count: Infinity })).toEqual(all);
    const first = await schemaOf(db.client);
    expect(first.relations.length).toBeGreaterThan(50);

    expect(await runMigrations({ databaseUrl: db.url, direction: 'down', count: Infinity })).toEqual([...all].reverse());
    const empty = await schemaOf(db.client);
    expect(empty.relations.map((r) => r.relname)).toEqual([MIGRATIONS_TABLE, `${MIGRATIONS_TABLE}_id_seq`, `${MIGRATIONS_TABLE}_pkey`]);
    expect(empty.functions).toEqual([]);
    expect(empty.enums).toEqual([]);
    expect(empty.views).toEqual([]);
    expect(empty.triggers).toEqual([]);

    await runMigrations({ databaseUrl: db.url, direction: 'up', count: Infinity });
    expect(await schemaOf(db.client)).toEqual(first);
  });
});
