// M2 staff schema (plans/m2-plan.md 2.2, 2.5, 5 and 5.1): staff allowlist, staff sessions, session settings and
// the append-only audit log (migration 0021), and what the app role may and may not do (migration 0022).
// The client connects as wfk_app, like the running app. Trigger behaviour is checked as the migration user too,
// because the app role is stopped by missing grants before the triggers run.

import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApprover } from '../helpers/fixtures';
import { APP_ROLE, createTestDb, PG, rejection, withOwner, type TestDb } from '../helpers/test-db';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb({ env: 'ci' });
});
afterAll(async () => {
  await db.drop();
});
beforeEach(async () => {
  await db.client.query('BEGIN');
});
afterEach(async () => {
  await db.client.query('ROLLBACK');
});

const q = async (sql: string, params: unknown[] = []) => (await db.client.query(sql, params)).rows;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest();

const insertAudit = async (actorId: string | null = null) =>
  (
    await q(
      `INSERT INTO audit_log (actor_id, action, entity, entity_id, after) VALUES ($1, 'test.write', 'product', 'p1', '{"x":1}')
       RETURNING id`,
      [actorId]
    )
  )[0]?.id as string;

describe('staff_allowlist', () => {
  it('takes one row per lower-case email, with a staff role', async () => {
    await q(`INSERT INTO staff_allowlist (email_lower, role) VALUES ('curator@example.com', 'curator')`);
    const dup = await rejection(db.client, `INSERT INTO staff_allowlist (email_lower, role) VALUES ('curator@example.com', 'owner')`);
    expect(dup.code).toBe(PG.UNIQUE_VIOLATION);
  });

  it.each([
    ['an upper-case email', `'Curator@Example.com'`, `'curator'`],
    ['a string that is not an email', `'curator'`, `'curator'`],
    ['the parent role', `'parent@example.com'`, `'parent'`]
  ])('refuses %s', async (_label, email, role) => {
    const err = await rejection(db.client, `INSERT INTO staff_allowlist (email_lower, role) VALUES (${email}, ${role})`);
    expect(err.code).toBe(PG.CHECK_VIOLATION);
  });
});

describe('staff_session', () => {
  it('has no column that could hold the token itself', async () => {
    const cols = await q(
      `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'staff_session' ORDER BY ordinal_position`
    );
    expect(cols).toEqual([
      { column_name: 'id', data_type: 'bytea' },
      { column_name: 'user_id', data_type: 'uuid' },
      { column_name: 'created_at', data_type: 'timestamp with time zone' },
      { column_name: 'last_seen_at', data_type: 'timestamp with time zone' },
      { column_name: 'expires_at', data_type: 'timestamp with time zone' },
      { column_name: 'revoked_at', data_type: 'timestamp with time zone' }
    ]);
  });

  it('stores a 32-byte hash and refuses any other length', async () => {
    const user = await insertApprover(db.client);
    await q(`INSERT INTO staff_session (id, user_id, expires_at) VALUES ($1, $2, now() + interval '12 hours')`, [tokenHash(), user]);
    for (const bytes of [randomBytes(16), randomBytes(43), Buffer.alloc(0)]) {
      const err = await rejection(
        db.client,
        `INSERT INTO staff_session (id, user_id, expires_at) VALUES ($1, $2, now() + interval '12 hours')`,
        [bytes, user]
      );
      expect(err.code).toBe(PG.CHECK_VIOLATION);
    }
  });

  it('refuses a session that expires before it starts', async () => {
    const user = await insertApprover(db.client);
    const err = await rejection(db.client, `INSERT INTO staff_session (id, user_id, expires_at) VALUES ($1, $2, now() - interval '1 second')`, [
      tokenHash(),
      user
    ]);
    expect(err.code).toBe(PG.CHECK_VIOLATION);
  });
});

describe('ops_setting session lengths', () => {
  it('defaults to 12 hours absolute and 2 hours idle (Q-M2-3)', async () => {
    expect(await q(`SELECT staff_session_hours, staff_idle_minutes FROM ops_setting`)).toEqual([
      { staff_session_hours: 12, staff_idle_minutes: 120 }
    ]);
  });

  it.each([
    ['staff_session_hours', 0],
    ['staff_session_hours', 25],
    ['staff_idle_minutes', 14],
    ['staff_idle_minutes', 721]
  ])('refuses %s = %i', async (column, value) => {
    const err = await rejection(db.client, `UPDATE ops_setting SET ${column} = $1`, [value]);
    expect(err.code).toBe(PG.CHECK_VIOLATION);
  });
});

describe('audit_log is append-only', () => {
  it('accepts inserts from the app role', async () => {
    expect(await insertAudit()).toBeTruthy();
  });

  it.each([
    ['UPDATE', `UPDATE audit_log SET action = 'edited'`],
    ['DELETE', `DELETE FROM audit_log`],
    ['TRUNCATE', `TRUNCATE audit_log`]
  ])('refuses %s from the app role (no grant)', async (_op, sql) => {
    await insertAudit();
    expect((await rejection(db.client, sql)).code).toBe(PG.INSUFFICIENT_PRIVILEGE);
  });

  it.each([
    ['UPDATE', `UPDATE audit_log SET action = 'edited'`],
    ['DELETE', `DELETE FROM audit_log`],
    ['TRUNCATE', `TRUNCATE audit_log`]
  ])('refuses %s even from the migration user (trigger)', (op, sql) =>
    withOwner(
      db,
      async (c) => {
        await c.query(`INSERT INTO audit_log (action, entity) VALUES ('test.write', 'product')`);
        const err = await rejection(c, sql);
        expect(err.code).toBe(PG.RAISE_EXCEPTION);
        expect(err.message).toContain(`audit_log is append-only: ${op}`);
      },
      { rollback: true }
    ));

  it('records the writing transaction: the same within one, different in another', async () => {
    const a = await insertAudit();
    const b = await insertAudit();
    const [mine] = await q(`SELECT pg_current_xact_id()::text AS txid`);
    expect(await q(`SELECT DISTINCT txid::text FROM audit_log WHERE id IN ($1, $2)`, [a, b])).toEqual([{ txid: mine?.txid }]);

    const other = new pg.Client({ connectionString: db.url });
    await other.connect();
    try {
      const { rows } = await other.query(
        `INSERT INTO audit_log (action, entity) VALUES ('test.other', 'product') RETURNING id, txid::text`
      );
      expect(rows[0]?.txid).not.toBe(mine?.txid);
      // Committed by `other`, so it outlives this test's rollback; it is append-only and cannot be removed.
    } finally {
      await other.end();
    }
  });
});

describe('audit_log and app_user deletion (M3 account deletion)', () => {
  it('has no foreign key from audit_log that would cascade or null on delete', async () => {
    const fks = await q(
      `SELECT conname, confdeltype, confupdtype FROM pg_constraint
       WHERE contype = 'f' AND (conrelid = 'audit_log'::regclass OR confrelid = 'audit_log'::regclass)`
    );
    // 'a' = NO ACTION. CASCADE or SET NULL would turn a user deletion into an UPDATE or DELETE on audit_log.
    expect(fks).toEqual([{ conname: 'audit_log_actor_id_fkey', confdeltype: 'a', confupdtype: 'a' }]);
  });

  it('refuses to delete a user who has audit rows, on the foreign key, and keeps the rows', async () => {
    const user = await insertApprover(db.client);
    await insertAudit(user);
    const err = await rejection(db.client, `DELETE FROM app_user WHERE id = $1`, [user]);
    expect(err.code).toBe(PG.FOREIGN_KEY_VIOLATION);
    expect(await q(`SELECT count(*)::int AS n FROM audit_log WHERE actor_id = $1`, [user])).toEqual([{ n: 1 }]);
  });

  it('deletes a user with no audit rows, and their staff sessions with them', async () => {
    const user = await insertApprover(db.client);
    await q(`INSERT INTO staff_session (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [tokenHash(), user]);
    await q(`DELETE FROM app_user WHERE id = $1`, [user]);
    expect(await q(`SELECT count(*)::int AS n FROM staff_session WHERE user_id = $1`, [user])).toEqual([{ n: 0 }]);
  });
});

describe('the app role (0022, plans/m2-plan.md 5.1)', () => {
  it('owns nothing and has no role attributes beyond login', async () => {
    expect(await q(`SELECT current_user AS who`)).toEqual([{ who: APP_ROLE }]);
    expect(
      await q(`SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = $1`, [APP_ROLE])
    ).toEqual([{ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false, rolreplication: false }]);
    expect(
      await q(
        `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
         WHERE r.rolname = $1`,
        [APP_ROLE]
      )
    ).toEqual([{ n: 0 }]);
  });

  it.each([
    ['drop the audit trigger', 'DROP TRIGGER audit_log_no_update_delete ON audit_log'],
    ['disable the audit triggers', 'ALTER TABLE audit_log DISABLE TRIGGER ALL'],
    ['replace the trigger function', `CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`],
    ['drop the trigger function', 'DROP FUNCTION audit_log_append_only() CASCADE'],
    ['create a table in public', 'CREATE TABLE probe (id int)'],
    ['create a table in pgboss', 'CREATE TABLE pgboss.probe (id int)'],
    ['alter a pg-boss table', 'ALTER TABLE pgboss.job ADD COLUMN probe int'],
    ['truncate a pg-boss table', 'TRUNCATE pgboss.job'],
    ['drop a table', 'DROP TABLE product CASCADE']
  ])('cannot %s', async (_label, sql) => {
    const err = await rejection(db.client, sql);
    // 42501: permission denied; must be owner. Both mean the app role was refused.
    expect([PG.INSUFFICIENT_PRIVILEGE]).toContain(err.code);
  });

  it('cannot grant itself more (Postgres only warns, and grants nothing)', async () => {
    await q('GRANT UPDATE, DELETE, TRUNCATE ON audit_log TO wfk_app');
    expect(await q(`SELECT has_table_privilege($1, 'audit_log', 'UPDATE, DELETE, TRUNCATE') AS any`, [APP_ROLE])).toEqual([{ any: false }]);
  });

  // Every table and view needs a decision here. A new relation without one fails this test, so its migration must
  // grant (or deliberately not grant) the app role what it needs.
  const RW = 'SELECT, INSERT, UPDATE, DELETE';
  const DECISIONS: Record<string, string> = {
    ...Object.fromEntries(
      [
        'app_user', 'asset', 'brand', 'brand_authorisation', 'brand_sales_report', 'catalogue_state', 'cdn_purge_outbox',
        'chat', 'child_profile', 'child_profile_interest', 'consent_record', 'deletion_request', 'editorial_profile',
        'evidence', 'feature_flag', 'guest_device_day', 'history_entry', 'import_run', 'llm_usage',
        'metrics_daily_rollup', 'ops_setting', 'product', 'product_impression_day', 'product_interest',
        'product_occasion', 'product_status_log', 'purchase_route', 'reason_line', 'redirect_event', 'saved_item',
        'scrape_diff', 'scrape_fixture', 'scrape_run', 'scrape_site', 'scrape_snapshot', 'session', 'spend_alert',
        'staff_allowlist', 'staff_session', 'wishlist', 'wishlist_item'
      ].map((t) => [t, RW])
    ),
    ...Object.fromEntries(
      [
        'age_band', 'budget_cap', 'category', 'interest_tag', 'occasion', 'deployment_env', 'pgmigrations',
        'product_visible', 'product_age_band', 'editorial_profile_current', 'evidence_current', 'redirect_counted',
        'metrics_daily', 'metrics_product'
      ].map((t) => [t, 'SELECT'])
    ),
    audit_log: 'SELECT, INSERT'
  };

  it('has exactly the decided rights on every table and view in public, and never TRUNCATE, REFERENCES or TRIGGER', async () => {
    const rows = await q(
      `SELECT c.relname AS name,
              array_to_string(ARRAY(
                SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
                WHERE has_table_privilege($1, c.oid, p)
              ), ', ') AS rights
       FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       ORDER BY c.relname`,
      [APP_ROLE]
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.rights]))).toEqual(
      Object.fromEntries(Object.entries(DECISIONS).sort(([a], [b]) => a.localeCompare(b)))
    );
  });

  // Table rights cover every column only if no column has rights of its own. This checks each column against its
  // table's decision (column rights are SELECT, INSERT, UPDATE), so a new column (for example import_run's counts and
  // warnings, 0023) is covered with no change here.
  it('has the same rights on every column as on its table', async () => {
    const rows = await q(
      `SELECT c.relname AS name, a.attname AS col,
              array_to_string(ARRAY(
                SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS p WHERE has_column_privilege($1, c.oid, a.attnum, p)
              ), ', ') AS rights
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       ORDER BY 1, 2`,
      [APP_ROLE]
    );
    const expected = (table: string) =>
      (DECISIONS[table] ?? '').split(', ').filter((p) => ['SELECT', 'INSERT', 'UPDATE'].includes(p)).join(', ');
    const wrong = rows.filter((r) => r.rights !== expected(String(r.name))).map((r) => `${r.name}.${r.col}: ${r.rights}`);
    expect(wrong).toEqual([]);
    const importRun = rows.filter((r) => r.name === 'import_run' && ['rows_created', 'rows_updated', 'rows_unchanged', 'warnings'].includes(String(r.col)));
    expect(importRun.map((r) => `${r.col}: ${r.rights}`)).toEqual([
      'rows_created: SELECT, INSERT, UPDATE',
      'rows_unchanged: SELECT, INSERT, UPDATE',
      'rows_updated: SELECT, INSERT, UPDATE',
      'warnings: SELECT, INSERT, UPDATE'
    ]);
  });

  it('can use pg-boss tables at runtime but not create anything there', async () => {
    expect(
      await q(
        `SELECT has_schema_privilege($1, 'pgboss', 'USAGE') AS usage, has_schema_privilege($1, 'pgboss', 'CREATE') AS create_pgboss,
                has_schema_privilege($1, 'public', 'CREATE') AS create_public,
                has_table_privilege($1, 'pgboss.job', 'SELECT, INSERT, UPDATE, DELETE') AS job_rw,
                has_table_privilege($1, 'pgboss.job', 'TRUNCATE') AS job_truncate`,
        [APP_ROLE]
      )
    ).toEqual([{ usage: true, create_pgboss: false, create_public: false, job_rw: true, job_truncate: false }]);
  });

  it('finds the five worker queues already created by the migration step', async () => {
    expect((await q(`SELECT name FROM pgboss.queue ORDER BY name`)).map((r) => r.name)).toEqual([
      'catalogue.sweep',
      'cdn.purge',
      'csv.import',
      'retention.purge',
      'sales.import'
    ]);
  });
});
