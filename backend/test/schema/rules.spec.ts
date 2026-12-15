// Publish gate, visibility, sweep and the clock (plan section 4.3, items 1, 2 and 8). Hard constraint 3: no record,
// no line. Every test runs in a transaction that is rolled back.

import { DEVELOPMENTAL_PATTERN, SAFETY_PATTERN, toPostgresPattern } from '@wfk/core/claims';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AT0,
  atPlusDays,
  DAY0,
  failingGateKeys,
  GATE_KEYS,
  insertBrand,
  seedProduct,
  visibleIds,
  type GateKey
} from '../helpers/fixtures';
import { createTestDb, PG, rejection, withOwner, type TestDb } from '../helpers/test-db';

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

const publish = (id: string) => `UPDATE product SET status = 'published' WHERE id = '${id}'`;

describe('publish gate (the checks of the former docs/scripts/schema-check.mjs, as assertions)', () => {
  it('blocks publishing a bare product, listing everything it lacks', async () => {
    const c = db.client;
    const brandId = await insertBrand(c);
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO product (brand_id, source_url, name, price_paise, price_as_of)
       VALUES ($1, 'https://example.com/p/bare', 'Bare', 100, $2) RETURNING id`,
      [brandId, DAY0]
    );
    const id = rows[0]?.id ?? '';
    expect(await failingGateKeys(c, id, AT0)).toEqual(['age', 'auth', 'category', 'evidence', 'photo', 'profile', 'reasons', 'route']);
    expect((await rejection(c, publish(id))).code).toBe(PG.CHECK_VIOLATION);
  });

  it('still blocks publishing when only evidence is missing', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c, { failing: 'evidence' });
    expect(await failingGateKeys(c, productId, AT0)).toEqual(['evidence']);
    const err = await rejection(c, publish(productId));
    expect(err.code).toBe(PG.CHECK_VIOLATION);
    expect(err.message).toContain('Evidence for every restricted claim');
  });

  it('lets a complete product publish, and it is visible', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c, { publish: true });
    const { rows } = await c.query('SELECT status FROM product WHERE id = $1', [productId]);
    expect(rows[0]?.status).toBe('published');
    expect(await visibleIds(c, AT0)).toEqual([productId]);
  });

  it('maps an 18-60 month product to the 0-2 and 3-5 bands', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    const { rows } = await c.query('SELECT band_slug FROM product_age_band WHERE product_id = $1 ORDER BY band_slug', [
      productId
    ]);
    expect(rows.map((r) => r.band_slug)).toEqual(['0-2', '3-5']);
  });

  it('rejects a suspended product without a reason', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    const err = await rejection(c, `UPDATE product SET status = 'suspended' WHERE id = $1`, [productId]);
    expect(err.code).toBe(PG.CHECK_VIOLATION);
  });

  it('rejects a second active purchase route', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    const err = await rejection(
      c,
      `INSERT INTO purchase_route (product_id, url, kind, disclosure_text)
       VALUES ($1, 'https://example.com/other', 'none', 'A second active route disclosure.')`,
      [productId]
    );
    expect(err.code).toBe(PG.UNIQUE_VIOLATION);
  });

  it('checks the row as written: publishing and removing the photo in one statement is rejected', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    const err = await rejection(
      c,
      `UPDATE product SET status = 'published', photo_asset_id = NULL WHERE id = $1`,
      [productId]
    );
    expect(err.message).toContain('Photo set');
  });
});

describe('each gate check fails on its own', () => {
  // The price check cannot fail: price_paise > 0 and price_as_of NOT NULL are table constraints, tested below.
  const reachable = GATE_KEYS.filter((k): k is Exclude<GateKey, 'price'> => k !== 'price');

  it.each(reachable)('%s', async (key) => {
    const c = db.client;
    const { productId } = await seedProduct(c, { failing: key });
    expect(await failingGateKeys(c, productId, AT0)).toEqual([key]);
    const err = await rejection(c, publish(productId));
    expect(err.code).toBe(PG.CHECK_VIOLATION);
  });

  it('price: the table refuses a zero price, so the gate check is a second line', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    const err = await rejection(c, 'UPDATE product SET price_paise = 0 WHERE id = $1', [productId]);
    expect(err.code).toBe(PG.CHECK_VIOLATION);
  });

  it('a complete product fails no check', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    expect(await failingGateKeys(c, productId, AT0)).toEqual([]);
  });
});

describe('visibility and the sweep at fixed instants', () => {
  it('hides a product once its safety evidence expires, and the sweep suspends it with the reason', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c, { publish: true });
    expect(await visibleIds(c, atPlusDays(4))).toEqual([productId]); // expires 2099-06-05: still current that day
    expect(await visibleIds(c, atPlusDays(5))).toEqual([]);

    const swept = await c.query('SELECT suspended_id, suspended_why FROM sweep_catalogue_at($1)', [atPlusDays(5)]);
    expect(swept.rows).toEqual([{ suspended_id: productId, suspended_why: 'Evidence missing or expired: safety_cert' }]);
    const after = await c.query('SELECT status, suspended_reason FROM product WHERE id = $1', [productId]);
    expect(after.rows[0]).toEqual({ status: 'suspended', suspended_reason: 'Evidence missing or expired: safety_cert' });
    const log = await c.query('SELECT from_status, to_status, reason FROM product_status_log WHERE product_id = $1', [
      productId
    ]);
    expect(log.rows).toEqual([
      { from_status: 'published', to_status: 'suspended', reason: 'Evidence missing or expired: safety_cert' }
    ]);
  });

  it('counts staleness in whole IST days: 30 days visible, 31 days hidden', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c, { publish: true });
    await c.query(`UPDATE evidence SET expires_on = NULL WHERE product_id = $1`, [productId]);
    expect(await visibleIds(c, atPlusDays(30))).toEqual([productId]);
    expect(await visibleIds(c, atPlusDays(31))).toEqual([]);
    const swept = await c.query('SELECT suspended_why FROM sweep_catalogue_at($1)', [atPlusDays(31)]);
    expect(swept.rows).toEqual([{ suspended_why: 'Stale: not refreshed for more than 30 days' }]);
  });

  it('hides products that are not published, have no photo, or have no active route', async () => {
    const c = db.client;
    const draft = await seedProduct(c);
    const noPhoto = await seedProduct(c, { publish: true });
    await c.query('UPDATE product SET photo_asset_id = NULL WHERE id = $1', [noPhoto.productId]);
    const noRoute = await seedProduct(c, { publish: true });
    await c.query(`UPDATE purchase_route SET status = 'inactive' WHERE product_id = $1`, [noRoute.productId]);
    const visible = await visibleIds(c, AT0);
    expect(visible).not.toContain(draft.productId);
    expect(visible).not.toContain(noPhoto.productId);
    expect(visible).not.toContain(noRoute.productId);
  });

  it('only approved evidence counts', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c, { publish: true });
    await c.query(`UPDATE evidence SET status = 'rejected' WHERE product_id = $1 AND claim_type = 'material'`, [productId]);
    const { rows } = await c.query('SELECT missing_evidence_at($1, $2) AS missing', [productId, AT0]);
    expect(rows[0]?.missing).toBe('{material}');
    expect(await visibleIds(c, AT0)).toEqual([]);
  });
});

describe('clock', () => {
  it('app_today is the India calendar day: 18:29:59Z is still the same day, 18:30Z is the next', async () => {
    const { rows } = await db.client.query(
      `SELECT app_today('2099-06-01T18:29:59Z')::text AS before, app_today('2099-06-01T18:30:00Z')::text AS after`
    );
    expect(rows[0]).toEqual({ before: '2099-06-01', after: '2099-06-02' });
  });

  it('only the now() wrappers read the clock; every other date rule takes an instant and goes through app_today (Q3)', async () => {
    const clock = `(now\\(\\)|current_date|current_timestamp|localtimestamp|localtime|clock_timestamp|statement_timestamp|transaction_timestamp)`;
    const { rows: fns } = await db.client.query<{ name: string }>(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosrc ~* $1 ORDER BY 1`,
      [clock]
    );
    expect(fns.map((f) => f.name)).toEqual(['enforce_publish_gate', 'missing_evidence', 'publish_gate', 'sweep_catalogue']);
    const { rows: views } = await db.client.query<{ name: string }>(
      `SELECT viewname AS name FROM pg_views WHERE schemaname = 'public' AND definition ~* $1 ORDER BY 1`,
      [clock]
    );
    expect(views.map((v) => v.name)).toEqual(['evidence_current', 'product_visible']);
  });

  it('the wrappers give the same answers as the _at functions at the same instant', async () => {
    const c = db.client;
    const published = await seedProduct(c, { publish: true });
    const draft = await seedProduct(c, { failing: 'evidence' });
    // Inside one transaction now() is fixed, so both sides see the same instant.
    const same = async (wrapper: string, atForm: string, params: unknown[] = []) => {
      const a = await c.query(wrapper, params);
      const b = await c.query(atForm, params);
      expect(a.rows).toEqual(b.rows);
      return a.rows;
    };
    const visible = await same(
      'SELECT id FROM product_visible ORDER BY id',
      'SELECT id FROM product_visible_at(now()) ORDER BY id'
    );
    expect(visible).toEqual([{ id: published.productId }]);
    await same('SELECT id FROM evidence_current ORDER BY id', 'SELECT id FROM evidence_current_at(now()) ORDER BY id');
    for (const id of [published.productId, draft.productId]) {
      await same('SELECT missing_evidence($1) AS m', 'SELECT missing_evidence_at($1, now()) AS m', [id]);
      await same('SELECT * FROM publish_gate($1) ORDER BY key', 'SELECT * FROM publish_gate_at($1, now()) ORDER BY key', [id]);
    }
  });
});

describe('restricted claims', () => {
  it('claims_in_texts uses the patterns from packages/core/src/claims.ts verbatim', async () => {
    const { rows } = await db.client.query(`SELECT pg_get_functiondef('claims_in_texts(text, text[])'::regprocedure) AS def`);
    const def: string = rows[0]?.def ?? '';
    expect(def).toContain(toPostgresPattern(SAFETY_PATTERN));
    expect(def).toContain(toPostgresPattern(DEVELOPMENTAL_PATTERN));
  });

  const stored = async (productId: string) => {
    const { rows } = await db.client.query(
      'SELECT asserted_claims::text[] AS stored, asserted_claims(id)::text[] AS computed FROM product WHERE id = $1',
      [productId]
    );
    return rows[0] as { stored: string[]; computed: string[] };
  };

  it('product.asserted_claims always equals the claims computed from the current rows (rules_v2)', async () => {
    const c = db.client;
    const { productId, approverId } = await seedProduct(c);
    const check = async (expected: string[]) => {
      const s = await stored(productId);
      expect(s.stored).toEqual(s.computed);
      expect(s.stored).toEqual(expected);
    };
    await check(['age_suitability', 'material', 'safety_cert']);
    await c.query(`UPDATE product SET short_description = 'A wooden stacker.', material = '' WHERE id = $1`, [productId]);
    await check(['age_suitability']);
    await c.query(`UPDATE editorial_profile SET intro = 'Boosts focus.' WHERE product_id = $1`, [productId]);
    await check(['age_suitability', 'developmental']);
    await c.query(
      `INSERT INTO editorial_profile (product_id, version, state, intro, drafted_by) VALUES ($1, 2, 'draft', 'Lead-free paint.', 'test')`,
      [productId]
    );
    await check(['age_suitability', 'developmental']); // a draft asserts nothing
    await c.query(`UPDATE editorial_profile SET state = 'approved', approved_by = $2, approved_at = now() WHERE product_id = $1 AND version = 2`, [
      productId,
      approverId
    ]);
    await check(['age_suitability', 'safety_cert']);
    await c.query(`DELETE FROM editorial_profile WHERE product_id = $1 AND version = 2`, [productId]);
    await check(['age_suitability', 'developmental']);
  });

  it('a product with a profile can be deleted (the profile trigger finds nothing to refresh)', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    await c.query('DELETE FROM product_status_log WHERE product_id = $1', [productId]);
    await c.query('DELETE FROM product WHERE id = $1', [productId]);
    const { rows } = await c.query('SELECT count(*)::int AS n FROM editorial_profile WHERE product_id = $1', [productId]);
    expect(rows[0]?.n).toBe(0);
  });

  const claimsFor = async (productId: string) => {
    const { rows } = await db.client.query('SELECT asserted_claims($1)::text[] AS claims', [productId]);
    return rows[0]?.claims as string[];
  };

  it('matches each field on its own: a claim split across two fields is not asserted', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    await c.query(`UPDATE product SET material = '', short_description = 'A wooden stacker. Non' WHERE id = $1`, [productId]);
    await c.query(`UPDATE editorial_profile SET intro = 'toxic paint free' WHERE product_id = $1`, [productId]);
    expect(await claimsFor(productId)).toEqual(['age_suitability']);
  });

  it('reads a point as its title and body together, and play ideas as title and prompt', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    await c.query(`UPDATE product SET material = '', short_description = 'A wooden stacker.' WHERE id = $1`, [productId]);
    await c.query(
      `UPDATE editorial_profile SET points = '[{"title": "Builds", "body": "fine motor control"}]',
                                    play_ideas = '[{"title": "Stack", "prompt": "It is BPA free"}]'
       WHERE product_id = $1`,
      [productId]
    );
    expect(await claimsFor(productId)).toEqual(['age_suitability', 'safety_cert', 'developmental']);
  });

  it('reads only the latest approved profile', async () => {
    const c = db.client;
    const { productId, approverId } = await seedProduct(c);
    await c.query(`UPDATE product SET material = '', short_description = 'A wooden stacker.' WHERE id = $1`, [productId]);
    await c.query(
      `INSERT INTO editorial_profile (product_id, version, state, intro, drafted_by) VALUES ($1, 2, 'draft', 'Improves focus.', 'test')`,
      [productId]
    );
    expect(await claimsFor(productId)).toEqual(['age_suitability']);
    await c.query(`UPDATE editorial_profile SET state = 'approved', approved_by = $2, approved_at = now() WHERE product_id = $1 AND version = 2`, [
      productId,
      approverId
    ]);
    expect(await claimsFor(productId)).toEqual(['age_suitability', 'developmental']);
  });
});

// Finding F15: a view written as SELECT * keeps the column list it had when it was created, so a column added to the
// table later is silently missing from the view until a migration recreates it. These three views are meant to be
// whole rows of their table; this fails as soon as one falls behind, telling the next migration to recreate it.
describe('whole-row views keep up with their tables', () => {
  const WHOLE_ROW_VIEWS = [
    ['product_visible', 'product'],
    ['evidence_current', 'evidence'],
    ['editorial_profile_current', 'editorial_profile']
  ] as const;
  const columns = async (relation: string, c: pg.Client = db.client) =>
    (
      await c.query<{ name: string; type: string }>(
        `SELECT column_name AS name, data_type AS type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
        [relation]
      )
    ).rows;

  it.each(WHOLE_ROW_VIEWS)('%s has exactly the columns of %s, in order', async (view, table) => {
    const tableColumns = await columns(table);
    expect(tableColumns.length).toBeGreaterThan(3);
    expect(await columns(view)).toEqual(tableColumns);
  });

  // ALTER TABLE needs the migration user; the app role owns no table (0022).
  it('the check notices a new column (so it cannot pass by accident)', () =>
    withOwner(
      db,
      async (c) => {
        await c.query('ALTER TABLE evidence ADD COLUMN f15_probe text');
        const tableColumns = await columns('evidence', c);
        const viewColumns = await columns('evidence_current', c);
        expect(tableColumns.map((x) => x.name)).toContain('f15_probe');
        expect(viewColumns.map((x) => x.name)).not.toContain('f15_probe');
      },
      { rollback: true }
    ));
});
