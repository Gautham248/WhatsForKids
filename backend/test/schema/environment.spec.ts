// The deployment_env row and the synthetic-data guard (plan section 4.3, item 6; section 4.7).
// Synthetic data is allowed in dev, CI and staging and refused in production, and in a database whose
// environment was never named (fails closed).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertBrand } from '../helpers/fixtures';
import { createTestDb, PG, rejection, withOwner, type Env, type TestDb } from '../helpers/test-db';

const dbs: Partial<Record<Env | 'unnamed', TestDb>> = {};
beforeAll(async () => {
  dbs.production = await createTestDb({ env: 'production' });
  dbs.unnamed = await createTestDb();
  dbs.ci = await createTestDb({ env: 'ci' });
  dbs.staging = await createTestDb({ env: 'staging' });
});
afterAll(async () => {
  await Promise.all(Object.values(dbs).map((d) => d.drop()));
});

const get = (key: keyof typeof dbs): TestDb => {
  const d = dbs[key];
  if (!d) throw new Error(`no ${key} database`);
  return d;
};

/** Runs `fn` in a transaction that is always rolled back. */
const inTx = async (db: TestDb, fn: (db: TestDb) => Promise<void>) => {
  await db.client.query('BEGIN');
  try {
    await fn(db);
  } finally {
    await db.client.query('ROLLBACK');
  }
};

const productSql = `INSERT INTO product (brand_id, source_url, name, price_paise, price_as_of, synthetic, legacy_ref)
                    VALUES ($1, $2, 'Test', 100, '2099-06-01', $3, $4)`;

describe.each(['production', 'unnamed'] as const)('synthetic guard in a %s database', (key) => {
  it.each([
    ['a brand flagged synthetic', { synthetic: true, url: 'https://example.com' }],
    ['a brand on an .example host', { synthetic: false, url: 'https://shop.example' }],
    ['a brand on a .test host with a port', { synthetic: false, url: 'https://shop.test:8080/' }],
    ['a brand on an .invalid host', { synthetic: false, url: 'http://brand.invalid/path' }]
  ])('rejects %s', (_label, brand) =>
    inTx(get(key), async ({ client: c }) => {
      const err = await rejection(c, 'INSERT INTO brand (name, url, platform, synthetic) VALUES ($1, $2, $3, $4)', [
        'Test',
        brand.url,
        'shopify',
        brand.synthetic
      ]);
      expect(err.code).toBe(PG.RAISE_EXCEPTION);
      expect(err.message).toContain('synthetic data is not allowed in production');
    })
  );

  it.each([
    ['a product flagged synthetic', ['https://example.com/p/1', true, null]],
    ['a product with a syn- demo id', ['https://example.com/p/2', false, 'syn-001']],
    ['a product on an .example host', ['https://shop.example/p/3', false, null]]
  ])('rejects %s', (_label, [url, synthetic, legacyRef]) =>
    inTx(get(key), async ({ client: c }) => {
      const brandId = await insertBrand(c);
      const err = await rejection(c, productSql, [brandId, url, synthetic, legacyRef]);
      expect(err.code).toBe(PG.RAISE_EXCEPTION);
    })
  );

  it('rejects turning a real row synthetic later', () =>
    inTx(get(key), async ({ client: c }) => {
      const brandId = await insertBrand(c);
      expect((await rejection(c, 'UPDATE brand SET synthetic = true WHERE id = $1', [brandId])).code).toBe(PG.RAISE_EXCEPTION);
    })
  );

  it('accepts a real brand and product', () =>
    inTx(get(key), async ({ client: c }) => {
      const brandId = await insertBrand(c, { url: 'https://example.com' });
      await c.query(productSql, [brandId, 'https://example.com/p/real', false, 'p-001']);
      const { rows } = await c.query('SELECT count(*)::int AS n FROM product');
      expect(rows[0]?.n).toBe(1);
    })
  );
});

describe.each(['ci', 'staging'] as const)('synthetic guard in a %s database', (key) => {
  it('accepts synthetic brands and products', () =>
    inTx(get(key), async ({ client: c }) => {
      const brandId = await insertBrand(c, { url: 'https://shop.example', synthetic: true });
      await c.query(productSql, [brandId, 'https://shop.example/p/1', true, 'syn-001']);
    })
  );
});

describe('deployment_env', () => {
  // The triggers below are the last guard; the app role cannot even reach them (0022 grants it SELECT only), so
  // they are exercised as the migration user, which db:init uses to name the environment.
  it.each(['INSERT INTO deployment_env (env) VALUES (\'dev\')', `UPDATE deployment_env SET env = 'dev'`, 'DELETE FROM deployment_env', 'TRUNCATE deployment_env'])(
    'is read-only for the app role: %s',
    (sql) =>
      inTx(get('ci'), async ({ client: c }) => {
        expect((await rejection(c, sql)).code).toBe(PG.INSUFFICIENT_PRIVILEGE);
      })
  );

  it.each(['production', 'ci'] as const)('cannot be changed in a %s database', (key) =>
    withOwner(get(key), async (c) => {
      const err = await rejection(c, `UPDATE deployment_env SET env = 'dev'`);
      expect(err.message).toContain('deployment_env cannot be changed');
    }, { rollback: true })
  );

  it('cannot be deleted or truncated in production', () =>
    withOwner(get('production'), async (c) => {
      for (const sql of ['DELETE FROM deployment_env', 'TRUNCATE deployment_env']) {
        const err = await rejection(c, sql);
        expect(err.message).toContain('cannot be removed from a production database');
      }
    }, { rollback: true })
  );

  it('can be removed outside production (so a dev database can be rebuilt)', () =>
    withOwner(get('ci'), async (c) => {
      await c.query('DELETE FROM deployment_env');
      const { rows } = await c.query('SELECT count(*)::int AS n FROM deployment_env');
      expect(rows[0]?.n).toBe(0);
    }, { rollback: true })
  );

  it('holds a single row with a known environment name', () =>
    withOwner(get('unnamed'), async (c) => {
      expect((await rejection(c, `INSERT INTO deployment_env (env) VALUES ('prod')`)).code).toBe(PG.CHECK_VIOLATION);
      await c.query(`INSERT INTO deployment_env (env) VALUES ('dev')`);
      expect((await rejection(c, `INSERT INTO deployment_env (env) VALUES ('ci')`)).code).toBe(PG.UNIQUE_VIOLATION);
    }, { rollback: true })
  );
});

// Decision Q4: the sponsored slot ships switched off. It is turned on only after a priced change under Clause 3.
describe('ops_setting.sponsored_on', () => {
  it('defaults to false, is NOT NULL, and the single row of a new production database is false', async () => {
    const c = get('production').client;
    const { rows: col } = await c.query(
      `SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name = 'ops_setting' AND column_name = 'sponsored_on'`
    );
    expect(col).toEqual([{ column_default: 'false', is_nullable: 'NO' }]);
    const { rows } = await c.query('SELECT sponsored_on FROM ops_setting');
    expect(rows).toEqual([{ sponsored_on: false }]);
  });
});
