// M2 staff schema (plans/m2-plan.md 2.2, 2.5, 5 and 5.1): staff allowlist, staff sessions, session settings and
// the append-only audit log. Migration 0021.

import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApprover } from '../helpers/fixtures';
import { createTestDb, PG, rejection, type TestDb } from '../helpers/test-db';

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
  it('accepts inserts', async () => {
    expect(await insertAudit()).toBeTruthy();
  });

  it.each([
    ['UPDATE', `UPDATE audit_log SET action = 'edited'`],
    ['DELETE', `DELETE FROM audit_log`],
    ['TRUNCATE', `TRUNCATE audit_log`]
  ])('refuses %s', async (op, sql) => {
    await insertAudit();
    const err = await rejection(db.client, sql);
    expect(err.code).toBe(PG.RAISE_EXCEPTION);
    expect(err.message).toContain(`audit_log is append-only: ${op}`);
  });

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
