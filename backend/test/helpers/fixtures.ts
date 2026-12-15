// Test rows. All names, hosts and texts are made up for the tests; hosts use the reserved example.com domain.
//
// Time: the rule functions get a fixed instant (AT0 and offsets from it), never the real clock. The publish gate
// trigger alone reads now(), so the fixture dates are chosen to pass it at any real date before 2099:
// authorisation until 2099-12-31, safety evidence until 2099-06-05.

import { randomBytes } from 'node:crypto';
import { DAY_MS } from '@wfk/core/clock';
import type pg from 'pg';

/** 12:00 IST on 2099-06-01: the UTC day and the IST day are the same. */
export const AT0 = '2099-06-01T06:30:00.000Z';
export const DAY0 = '2099-06-01';
export const SAFETY_EXPIRES = '2099-06-05';

export const atPlusDays = (days: number) => new Date(Date.parse(AT0) + days * DAY_MS).toISOString();

export const GATE_KEYS = [
  'name',
  'photo',
  'age',
  'price',
  'url',
  'category',
  'auth',
  'profile',
  'reasons',
  'route',
  'evidence'
] as const;
export type GateKey = (typeof GATE_KEYS)[number];

export type Seeded = {
  approverId: string;
  brandId: string;
  productId: string;
  photoId: string | null;
};

const token = () => randomBytes(6).toString('hex');

const one = async (c: pg.Client, sql: string, params: unknown[]): Promise<string> => {
  const { rows } = await c.query<{ id: string }>(sql, params);
  const id = rows[0]?.id;
  if (!id) throw new Error(`fixture insert returned no id: ${sql}`);
  return id;
};

export const insertApprover = (c: pg.Client) =>
  one(c, `INSERT INTO app_user (google_sub, email, role) VALUES ($1, $2, 'approver') RETURNING id`, [
    `test-${token()}`,
    `approver-${token()}@example.com`
  ]);

export const insertBrand = (
  c: pg.Client,
  { url = 'https://example.com', synthetic = false }: { url?: string; synthetic?: boolean } = {}
) =>
  one(c, `INSERT INTO brand (name, url, platform, synthetic) VALUES ('Test brand', $1, 'shopify', $2) RETURNING id`, [
    url,
    synthetic
  ]);

export const insertPhoto = (c: pg.Client) =>
  one(
    c,
    `INSERT INTO asset (kind, storage_key, mime, bytes, sha256) VALUES ('photo', $1, 'image/jpeg', 1, 'test') RETURNING id`,
    [`photos/test-${token()}.jpg`]
  );

/**
 * A product that passes all 11 gate checks at AT0, except the one named in `failing`. Its copy asserts three
 * restricted claims: age_suitability (always), material ("Beech wood") and safety_cert ("ISI-marked").
 * With `publish`, it is then moved to 'published' through the gate trigger.
 */
export const seedProduct = async (
  c: pg.Client,
  { failing, publish = false }: { failing?: GateKey; publish?: boolean } = {}
): Promise<Seeded> => {
  const approverId = await insertApprover(c);
  const brandId = await insertBrand(c);
  await c.query(`INSERT INTO brand_authorisation (brand_id, granted_on, expires_on) VALUES ($1, '2020-01-01', $2)`, [
    brandId,
    failing === 'auth' ? '2020-06-01' : '2099-12-31'
  ]);
  const photoId = failing === 'photo' ? null : await insertPhoto(c);
  const productId = await one(
    c,
    `INSERT INTO product (brand_id, source_url, name, price_paise, price_as_of, photo_asset_id, category_slug,
                          age_min_months, age_max_months, material, short_description, last_checked_at)
     VALUES ($1, $2, $3, 89900, $4, $5, $6, $7, $8, 'Beech wood', 'ISI-marked wooden stacker.', $9) RETURNING id`,
    [
      brandId,
      failing === 'url' ? `ftp://example.com/p/${token()}` : `https://example.com/p/${token()}`,
      failing === 'name' ? ' ' : 'Test stacker',
      DAY0,
      photoId,
      failing === 'category' ? null : 'building',
      failing === 'age' ? null : 18,
      failing === 'age' ? null : 60,
      AT0
    ]
  );
  await c.query(
    `INSERT INTO editorial_profile (product_id, version, state, intro, why_picked, drafted_by, approved_by, approved_at)
     VALUES ($1, 1, $2, 'A stacker.', 'Easy to start.', 'test', $3, $4)`,
    [productId, failing === 'profile' ? 'draft' : 'approved', approverId, AT0]
  );
  const reasons = failing === 'reasons' ? ['age_fit', 'gift'] : ['age_fit', 'gift', 'budget'];
  for (const tag of reasons) {
    await c.query(
      `INSERT INTO reason_line (product_id, tag, text, approved_by, approved_at) VALUES ($1, $2, 'Test reason.', $3, $4)`,
      [productId, tag, approverId, AT0]
    );
  }
  if (failing !== 'route') {
    await c.query(
      `INSERT INTO purchase_route (product_id, url, kind, disclosure_text)
       VALUES ($1, 'https://example.com/buy', 'none', 'We have no commercial arrangement with this brand.')`,
      [productId]
    );
  }
  const evidence: [string, string | null][] = [
    ['age_suitability', null],
    ['safety_cert', SAFETY_EXPIRES],
    ...(failing === 'evidence' ? [] : [['material', null] as [string, null]])
  ];
  for (const [claim, expires] of evidence) {
    await c.query(
      `INSERT INTO evidence (product_id, claim_type, claim_text, issued_on, expires_on, approver_id, approved_at, status)
       VALUES ($1, $2, 'Test record', '2026-01-01', $3, $4, $5, 'approved')`,
      [productId, claim, expires, approverId, AT0]
    );
  }
  if (publish) await c.query(`UPDATE product SET status = 'published' WHERE id = $1`, [productId]);
  return { approverId, brandId, productId, photoId };
};

export const catalogueVersion = async (c: pg.Client): Promise<number> => {
  const { rows } = await c.query<{ version: string }>('SELECT version FROM catalogue_state');
  return Number(rows[0]?.version);
};

export const visibleIds = async (c: pg.Client, at: string): Promise<string[]> => {
  const { rows } = await c.query<{ id: string }>('SELECT id FROM product_visible_at($1) ORDER BY id', [at]);
  return rows.map((r) => r.id);
};

export const failingGateKeys = async (c: pg.Client, productId: string, at: string): Promise<string[]> => {
  const { rows } = await c.query<{ key: string }>(
    'SELECT key FROM publish_gate_at($1, $2) WHERE NOT ok ORDER BY key',
    [productId, at]
  );
  return rows.map((r) => r.key);
};
