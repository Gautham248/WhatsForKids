// Catalogue version bumps and the CDN purge outbox (plan section 4.3, items 4 and 5).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { catalogueVersion, insertPhoto, seedProduct, type Seeded } from '../helpers/fixtures';
import { createTestDb, type TestDb } from '../helpers/test-db';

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

describe('catalogue version', () => {
  // One statement per table that can change what a parent sees. Each must bump the version exactly once.
  const statements: [string, (s: Seeded) => [string, unknown[]]][] = [
    ['product', (s) => ['UPDATE product SET curator_boost = 3 WHERE id = $1', [s.productId]]],
    ['evidence', (s) => [`UPDATE evidence SET claim_text = 'Changed' WHERE product_id = $1`, [s.productId]]],
    ['purchase_route', (s) => [`UPDATE purchase_route SET terms = '{"x": 1}' WHERE product_id = $1`, [s.productId]]],
    ['reason_line', (s) => [`UPDATE reason_line SET text = 'Changed.' WHERE product_id = $1`, [s.productId]]],
    ['brand', (s) => [`UPDATE brand SET name = 'Renamed' WHERE id = $1`, [s.brandId]]],
    ['brand_authorisation', (s) => [`UPDATE brand_authorisation SET expires_on = '2099-12-30' WHERE brand_id = $1`, [s.brandId]]],
    ['editorial_profile', (s) => [`UPDATE editorial_profile SET intro = 'Changed.' WHERE product_id = $1`, [s.productId]]],
    ['product_interest', (s) => [`INSERT INTO product_interest (product_id, interest_slug) VALUES ($1, 'building')`, [s.productId]]],
    ['product_occasion', (s) => [`INSERT INTO product_occasion (product_id, occasion_slug) VALUES ($1, 'birthday')`, [s.productId]]],
    ['asset', (s) => [`UPDATE asset SET mime = 'image/png' WHERE id = $1`, [s.photoId]]],
    ['ops_setting', () => ['UPDATE ops_setting SET limit_vague = 5', []]]
  ];

  it.each(statements)('a change to %s bumps it', async (_table, statement) => {
    const c = db.client;
    const seeded = await seedProduct(c, { publish: true });
    const before = await catalogueVersion(c);
    const [sql, params] = statement(seeded);
    await c.query(sql, params);
    expect(await catalogueVersion(c)).toBe(before + 1);
  });
});

describe('CDN purge outbox', () => {
  const outbox = async (productId: string) => {
    const { rows } = await db.client.query<{ reason: string }>(
      'SELECT reason FROM cdn_purge_outbox WHERE product_id = $1 ORDER BY id',
      [productId]
    );
    return rows.map((r) => r.reason);
  };
  const clear = () => db.client.query('DELETE FROM cdn_purge_outbox');

  it('gets a product row on publish and on unpublish', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c);
    await clear();
    await c.query(`UPDATE product SET status = 'published' WHERE id = $1`, [productId]);
    expect(await outbox(productId)).toEqual(['product']);
    await clear();
    await c.query(`UPDATE product SET status = 'suspended', suspended_reason = 'Test' WHERE id = $1`, [productId]);
    expect(await outbox(productId)).toEqual(['product']);
  });

  it('gets a product row on a price change and a photo change of a published product', async () => {
    const c = db.client;
    const { productId } = await seedProduct(c, { publish: true });
    await clear();
    await c.query('UPDATE product SET price_paise = 99900 WHERE id = $1', [productId]);
    expect(await outbox(productId)).toEqual(['product']);
    await clear();
    const photo = await insertPhoto(c);
    await c.query('UPDATE product SET photo_asset_id = $2 WHERE id = $1', [productId, photo]);
    expect(await outbox(productId)).toEqual(['product']);
  });

  it('ignores a refresh that only moves last_checked_at, and changes to unpublished products', async () => {
    const c = db.client;
    const published = await seedProduct(c, { publish: true });
    const draft = await seedProduct(c);
    await clear();
    await c.query(`UPDATE product SET last_checked_at = last_checked_at + interval '1 day' WHERE id = $1`, [published.productId]);
    await c.query('UPDATE product SET price_paise = 99900 WHERE id = $1', [draft.productId]);
    expect(await outbox(published.productId)).toEqual([]);
    expect(await outbox(draft.productId)).toEqual([]);
  });

  it.each([
    ['evidence', `UPDATE evidence SET expires_on = '2099-06-04' WHERE product_id = $1 AND claim_type = 'safety_cert'`],
    ['route', `UPDATE purchase_route SET status = 'inactive' WHERE product_id = $1`],
    ['profile', `UPDATE editorial_profile SET intro = 'Changed.' WHERE product_id = $1`],
    ['reasons', `DELETE FROM reason_line WHERE product_id = $1 AND tag = 'budget'`]
  ])('gets a %s row when that table changes', async (reason, sql) => {
    const c = db.client;
    const { productId } = await seedProduct(c, { publish: true });
    await clear();
    await c.query(sql, [productId]);
    expect(await outbox(productId)).toEqual([reason]);
  });
});
