// Hard constraint 1 (no raw chat text stored) and 8 (child data minimal, never tracked): plan section 4.3,
// items 1, 3, 7 and 9.

import { BANDS, BUDGETS, CATEGORIES, INTERESTS, type Gender, type Occasion, type Recipient } from '@wfk/core/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApprover } from '../helpers/fixtures';
import { createTestDb, PG, rejection, type TestDb } from '../helpers/test-db';

// Record<Union, true> makes the compiler fail if core adds a value these tests do not cover.
const OCCASIONS = Object.keys({ birthday: true, festival: true, return_gift: true } satisfies Record<Occasion, true>);
const RECIPIENTS = Object.keys({ own: true, gift: true } satisfies Record<Recipient, true>);
const GENDERS = Object.keys({ boy: true, girl: true } satisfies Record<Gender, true>);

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

const coded = async (slots: unknown): Promise<boolean> => {
  const { rows } = await db.client.query('SELECT slots_are_coded($1::jsonb) AS ok', [JSON.stringify(slots)]);
  return rows[0]?.ok === true;
};

describe('slots_are_coded', () => {
  it('accepts every vocabulary value in every position', async () => {
    const values: Record<string, unknown[]> = {
      age: BANDS,
      budget: BUDGETS,
      category: Object.keys(CATEGORIES),
      interests: [[], ...Object.keys(INTERESTS).map((i) => [i]), Object.keys(INTERESTS).slice(0, 2)],
      recipient: RECIPIENTS,
      occasion: OCCASIONS,
      gender: GENDERS,
      personalisable: [true, false]
    };
    for (const [key, list] of Object.entries(values)) {
      for (const value of list) expect(await coded({ [key]: value }), `${key}=${JSON.stringify(value)}`).toBe(true);
    }
    expect(await coded({})).toBe(true);
    expect(
      await coded({ age: '3-5', budget: 2000, category: 'stem', interests: ['space', 'dinosaurs'], recipient: 'gift', occasion: 'birthday', gender: 'girl', personalisable: true })
    ).toBe(true);
  });

  it.each([
    ['an unknown key', { age: '3-5', raw: 'my daughter Aisha' }],
    ['free text as the age', { age: 'my daughter is 4' }],
    ['a budget as a string', { budget: '1000' }],
    ['a budget that is not a cap', { budget: 1500 }],
    ['free text as the category', { category: 'Gift for Aisha' }],
    ['a category that is too long', { category: 'a'.repeat(33) }],
    ['free text as an interest', { interests: ['dinosaurs and Aisha'] }],
    ['uppercase interests', { interests: ['Dinosaurs'] }],
    ['three interests', { interests: ['space', 'art', 'music'] }],
    ['an interest that is not a string', { interests: [{ name: 'Aisha' }] }],
    ['interests as a string', { interests: 'space' }],
    ['free text as the recipient', { recipient: 'my niece Aisha' }],
    ['free text as the occasion', { occasion: "Aisha's birthday" }],
    ['a name as the gender', { gender: 'Aisha' }],
    ['a string as personalisable', { personalisable: 'Aisha' }],
    ['an array instead of an object', ['3-5']],
    ['a string instead of an object', 'my daughter Aisha']
  ])('rejects %s', async (_label, slots) => {
    expect(await coded(slots)).toBe(false);
  });

  it('is enforced on every table that stores slots', async () => {
    const c = db.client;
    const userId = await insertApprover(c);
    const freeText = JSON.stringify({ age: '3-5', raw: 'my daughter Aisha' });
    const history = await rejection(
      c,
      `INSERT INTO history_entry (user_id, slots, product_ids) VALUES ($1, $2, '{}')`,
      [userId, freeText]
    );
    expect(history.code).toBe(PG.CHECK_VIOLATION);
    await c.query(`INSERT INTO history_entry (user_id, slots, product_ids) VALUES ($1, $2, '{}')`, [
      userId,
      JSON.stringify({ age: '3-5', interests: ['dinosaurs'] })
    ]);
    const { rows } = await c.query(
      `SELECT conrelid::regclass::text AS tbl FROM pg_constraint
       WHERE contype = 'c' AND pg_get_constraintdef(oid) LIKE '%slots_are_coded(slots)%' ORDER BY 1`
    );
    expect(rows.map((r) => r.tbl)).toEqual(['history_entry', 'redirect_event']);
  });
});

describe('no text columns where conversations are recorded', () => {
  it('session, chat, redirect_event, history_entry and product_impression_day have no text-like column names', async () => {
    const { rows } = await db.client.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('session', 'chat', 'redirect_event', 'history_entry', 'product_impression_day')
         AND (column_name LIKE '%text%' OR column_name LIKE '%message%' OR column_name LIKE '%raw%')`
    );
    expect(rows).toEqual([]);
  });
});

describe('child data', () => {
  const insertChild = async () => {
    const c = db.client;
    const userId = await insertApprover(c);
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO consent_record (user_id, notice_version, notice_text_hash) VALUES ($1, 'test', 'test') RETURNING id`,
      [userId]
    );
    return c.query(
      `INSERT INTO child_profile (user_id, label, age_band, consent_id) VALUES ($1, 'Child 1', '3-5', $2) RETURNING id`,
      [userId, rows[0]?.id]
    );
  };

  it('rejects a child profile while the child_profiles flag is off', async () => {
    const c = db.client;
    await c.query('SAVEPOINT child');
    const err = await insertChild().then(
      () => null,
      (e: unknown) => e
    );
    await c.query('ROLLBACK TO SAVEPOINT child');
    expect(err).toMatchObject({ code: PG.RAISE_EXCEPTION, message: 'child profiles are turned off' });
  });

  it('accepts one once the flag is on, with a fixed label only', async () => {
    const c = db.client;
    await c.query(`UPDATE feature_flag SET enabled = true WHERE key = 'child_profiles'`);
    const { rows } = await insertChild();
    expect(rows).toHaveLength(1);
    const err = await rejection(c, `UPDATE child_profile SET label = 'Aisha' WHERE id = $1`, [rows[0]?.id]);
    expect(err.code).toBe(PG.CHECK_VIOLATION);
  });

  // Finding F33: withdrawal deletes the parent's child profiles in SQL (migration 0019).
  it('withdrawing consent deletes every child profile of that parent, and only theirs', async () => {
    const c = db.client;
    await c.query(`UPDATE feature_flag SET enabled = true WHERE key = 'child_profiles'`);
    const parent = async () => {
      const userId = await insertApprover(c);
      const consent = await c.query<{ id: string }>(
        `INSERT INTO consent_record (user_id, notice_version, notice_text_hash) VALUES ($1, 'test', 'test') RETURNING id`,
        [userId]
      );
      const consentId = consent.rows[0]?.id;
      for (const label of ['Child 1', 'Child 2']) {
        await c.query(`INSERT INTO child_profile (user_id, label, age_band, consent_id) VALUES ($1, $2, '3-5', $3)`, [userId, label, consentId]);
      }
      await c.query(
        `INSERT INTO child_profile_interest (child_profile_id, interest_slug)
         SELECT id, 'dinosaurs' FROM child_profile WHERE user_id = $1`,
        [userId]
      );
      return { userId, consentId };
    };
    const a = await parent();
    const b = await parent();
    await c.query('UPDATE consent_record SET withdrawn_at = now() WHERE id = $1', [a.consentId]);
    const count = async (userId: string) =>
      (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM child_profile WHERE user_id = $1', [userId])).rows[0]?.n;
    expect(await count(a.userId)).toBe(0);
    expect(await count(b.userId)).toBe(2);
    const orphans = await c.query(
      `SELECT count(*)::int AS n FROM child_profile_interest i LEFT JOIN child_profile p ON p.id = i.child_profile_id WHERE p.id IS NULL`
    );
    expect(orphans.rows[0]?.n).toBe(0);

    // A withdrawal is never undone, and no profile can be added on a withdrawn consent or another parent's consent.
    expect((await rejection(c, 'UPDATE consent_record SET withdrawn_at = NULL WHERE id = $1', [a.consentId])).code).toBe(PG.RAISE_EXCEPTION);
    const onWithdrawn = await rejection(c, `INSERT INTO child_profile (user_id, label, age_band, consent_id) VALUES ($1, 'Child 3', '3-5', $2)`, [
      a.userId,
      a.consentId
    ]);
    expect(onWithdrawn).toMatchObject({ code: PG.RAISE_EXCEPTION, message: 'a child profile needs current consent from the same parent' });
    const otherParents = await rejection(c, `INSERT INTO child_profile (user_id, label, age_band, consent_id) VALUES ($1, 'Child 3', '3-5', $2)`, [
      a.userId,
      b.consentId
    ]);
    expect(otherParents.code).toBe(PG.RAISE_EXCEPTION);
  });

  // Finding F34: the Google display name is not stored (migration 0020).
  it('app_user stores no display name', async () => {
    const { rows } = await db.client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_user' ORDER BY 1`
    );
    expect(rows.map((r) => r.column_name)).toEqual(['created_at', 'deleted_at', 'email', 'google_sub', 'id', 'role']);
  });

  it('nothing but child_profile_interest references child_profile', async () => {
    const { rows } = await db.client.query(
      `SELECT conrelid::regclass::text AS tbl FROM pg_constraint
       WHERE contype = 'f' AND confrelid = 'child_profile'::regclass ORDER BY 1`
    );
    expect(rows.map((r) => r.tbl)).toEqual(['child_profile_interest']);
  });
});
