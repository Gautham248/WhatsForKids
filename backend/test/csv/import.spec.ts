// T16: catalogue CSV import/export and the brand sales import over Postgres (plan 8.2-8.6).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_PRODUCT_HEADER, parseCsv, PRODUCT_EXPORT_HEADER, PRODUCT_HEADER, toCsv } from '@wfk/core/csv';
import { makeSeed } from '@wfk/core/demo-data/seed';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyProductRows, exportProductsCsv, importProductsCsv } from '@/src/csv/products';
import { importSalesCsv } from '@/src/csv/sales';
import { createDb, type Db } from '@/src/db/client';
import { loadDemoData } from '@/src/demo-data/load';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = new Date('2026-12-01T06:30:00.000Z');
let testDb: TestDb;
let db: Db;
let closeDb: () => Promise<void>;
const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;
const version = async () => Number((await q<{ version: string }>('SELECT version FROM catalogue_state'))[0]?.version);
const productCount = async () => Number((await q<{ n: string }>('SELECT count(*) AS n FROM product'))[0]?.n);

/** The export with one cell of one product changed. */
const editExport = (text: string, productId: string, column: (typeof PRODUCT_EXPORT_HEADER)[number], value: string) => {
  const grid = parseCsv(text);
  const col = PRODUCT_EXPORT_HEADER.indexOf(column);
  return `${toCsv(grid.map((r) => (r[0] === productId ? r.map((c, i) => (i === col ? value : c)) : r)))}\n`;
};

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  ({ db, close: closeDb } = createDb({ databaseUrl: testDb.url, maxConnections: 2, statementTimeoutMs: 30_000 }));
  await loadDemoData(db, makeSeed(T0, { synthetic: true }));
});
afterAll(async () => {
  await closeDb();
  await testDb.drop();
});

describe('catalogue CSV', () => {
  it('round trip: export, import, export gives the same bytes and changes nothing', async () => {
    const first = await exportProductsCsv(db);
    const v = await version();
    const result = await importProductsCsv(db, first, T0);
    expect(result).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: await productCount() });
    expect(await exportProductsCsv(db)).toBe(first);
    expect(await version()).toBe(v);
    expect(first.split('\n')[0]).toBe(PRODUCT_EXPORT_HEADER.join(','));
  });

  it('updates an edited row through ordinary SQL (version bump), and never changes the stage', async () => {
    const p = (await q<{ id: string; price_paise: number; status: string }>(`SELECT id, price_paise, status FROM product WHERE status = 'discovered' ORDER BY id LIMIT 1`))[0];
    const text = editExport(editExport(await exportProductsCsv(db), p?.id ?? '', 'price_inr', '1234.5'), p?.id ?? '', 'status', 'published');
    const v = await version();
    expect(await importProductsCsv(db, text, T0)).toMatchObject({ ok: true, created: 0, updated: 1 });
    expect(await q('SELECT price_paise, status FROM product WHERE id = $1', [p?.id])).toEqual([{ price_paise: 123_450, status: p?.status }]);
    expect(await version()).toBeGreaterThan(v);
  });

  it('creates a new product as discovered, with its interests and occasions', async () => {
    const brand = (await q<{ id: string; url: string }>('SELECT id, url FROM brand ORDER BY id LIMIT 1'))[0];
    const host = new URL(brand?.url ?? '').hostname;
    const header = PRODUCT_EXPORT_HEADER.slice(0, -1).join(',');
    const text = `${header}\n,${brand?.id},https://${host}/p/csv-new,CSV kite,449,2026-11-20,outdoor,72,144,space|art,festival|birthday,,,,,true,2\n`;
    const result = await importProductsCsv(db, text, T0);
    expect(result).toMatchObject({ ok: true, created: 1 });
    const [row] = await q<{ id: string; status: string; giftable: boolean }>(`SELECT id, status, giftable FROM product WHERE source_url = $1`, [`https://${host}/p/csv-new`]);
    expect(row).toMatchObject({ status: 'discovered', giftable: true });
    expect(await q('SELECT interest_slug FROM product_interest WHERE product_id = $1 ORDER BY 1', [row?.id])).toEqual([
      { interest_slug: 'art' },
      { interest_slug: 'space' }
    ]);
    expect(await q('SELECT occasion_slug FROM product_occasion WHERE product_id = $1 ORDER BY 1', [row?.id])).toEqual([
      { occasion_slug: 'birthday' },
      { occasion_slug: 'festival' }
    ]);
  });

  it('all-or-nothing: one bad row and nothing is written', async () => {
    const before = await exportProductsCsv(db);
    const p = (await q<{ id: string }>('SELECT id FROM product ORDER BY id LIMIT 2'));
    let text = editExport(before, p[0]?.id ?? '', 'name', 'Renamed by CSV');
    text = editExport(text, p[1]?.id ?? '', 'price_inr', '-3');
    const result = await importProductsCsv(db, text, T0);
    expect(result).toMatchObject({ ok: false, errors: [expect.objectContaining({ column: 'price_inr', code: 'bad_price' })] });
    expect(result.ok ? [] : result.errors).toHaveLength(1);
    expect(await exportProductsCsv(db)).toBe(before);
  });
});

describe('occasions column, header compatibility and result counts (M2-T02)', () => {
  /** M1's export of the demo seed's first five products, written by M1's own code (commit 7f5e230). */
  const M1_EXPORT = readFileSync(join(import.meta.dirname, 'fixtures', 'm1-export.csv'), 'utf8');
  const purges = async () => Number((await q<{ n: string }>('SELECT count(*) AS n FROM cdn_purge_outbox'))[0]?.n);
  const occasionsOf = async (id: string) =>
    (await q<{ occasion_slug: string }>('SELECT occasion_slug FROM product_occasion WHERE product_id = $1 ORDER BY 1', [id])).map((r) => r.occasion_slug);
  /** The current export without the occasions column: the shape of an M1 import file made from today's data. */
  const withoutOccasions = (text: string) => {
    const col = PRODUCT_EXPORT_HEADER.indexOf('occasions');
    return `${toCsv(parseCsv(text).filter((r) => r.length > 1).map((r) => r.filter((_c, i) => i !== col)))}\n`;
  };
  const FIRST = '00000000-0000-4000-8000-000000000001';

  it('the M1 fixture is the old 17-column export', () => {
    expect(M1_EXPORT.split('\n')[0]).toBe([...LEGACY_PRODUCT_HEADER, 'status'].join(','));
    expect(M1_EXPORT.split('\n')[0]).not.toContain('occasions');
  });

  it('sets occasions from the new column, counts the row as updated, and clears them with a blank cell', async () => {
    const set = editExport(await exportProductsCsv(db), FIRST, 'occasions', 'return_gift|birthday');
    expect(await importProductsCsv(db, set, T0)).toMatchObject({ ok: true, created: 0, updated: 1 });
    expect(await occasionsOf(FIRST)).toEqual(['birthday', 'return_gift']);
    const cleared = editExport(await exportProductsCsv(db), FIRST, 'occasions', '');
    expect(await importProductsCsv(db, cleared, T0)).toMatchObject({ ok: true, updated: 1 });
    expect(await occasionsOf(FIRST)).toEqual([]);
  });

  it('an old file (no occasions column) leaves every product\'s occasions as they are, and changes nothing else', async () => {
    await importProductsCsv(db, editExport(await exportProductsCsv(db), FIRST, 'occasions', 'festival'), T0);
    const [v, p] = [await version(), await purges()];
    const result = await importProductsCsv(db, withoutOccasions(await exportProductsCsv(db)), T0);
    expect(result).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: await productCount() });
    expect(await occasionsOf(FIRST)).toEqual(['festival']);
    expect([await version(), await purges()]).toEqual([v, p]);
  });

  it('re-imports the committed M1 export file as all unchanged: no version bump, no purge, occasions kept', async () => {
    await importProductsCsv(db, editExport(await exportProductsCsv(db), FIRST, 'occasions', 'birthday'), T0);
    const [v, p] = [await version(), await purges()];
    const before = await exportProductsCsv(db);
    expect(await importProductsCsv(db, M1_EXPORT, T0)).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: 5 });
    expect([await version(), await purges()]).toEqual([v, p]);
    expect(await exportProductsCsv(db)).toBe(before);
    expect(await occasionsOf(FIRST)).toEqual(['birthday']);
  });

  it('new export, re-import: every row unchanged, no version bump, no purge', async () => {
    const text = await exportProductsCsv(db);
    expect(text.split('\n')[0]).toBe(PRODUCT_EXPORT_HEADER.join(','));
    const [v, p] = [await version(), await purges()];
    expect(await importProductsCsv(db, text, T0)).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: await productCount() });
    expect([await version(), await purges()]).toEqual([v, p]);
  });

  it('counts a mixed file exactly: one created, two updated, the rest unchanged', async () => {
    const brand = (await q<{ id: string; url: string }>('SELECT id, url FROM brand ORDER BY id LIMIT 1'))[0];
    const ids = (await q<{ id: string }>('SELECT id FROM product ORDER BY id LIMIT 3')).map((r) => r.id);
    let text = editExport(await exportProductsCsv(db), ids[1] ?? '', 'name', 'Renamed for counts');
    text = editExport(text, ids[2] ?? '', 'interests', 'art');
    const newRow = PRODUCT_HEADER.map((h) =>
      ({ brand: brand?.id ?? '', source_url: `https://${new URL(brand?.url ?? '').hostname}/p/counts`, name: 'Counts kite', price_inr: '99', price_as_of: '2026-11-20', giftable: 'false' })[h as string] ?? ''
    );
    text += `${toCsv([[...newRow, '']])}\n`;
    const total = (await productCount()) + 1;
    expect(await importProductsCsv(db, text, T0)).toMatchObject({ ok: true, created: 1, updated: 2, unchanged: total - 3 });
  });

  it('warns about more than 3 interests with the line, and still imports', async () => {
    const text = editExport(await exportProductsCsv(db), FIRST, 'interests', 'art|space|music|animals');
    const line = parseCsv(text).findIndex((r) => r[0] === FIRST) + 1;
    const result = await importProductsCsv(db, text, T0);
    expect(result).toMatchObject({ ok: true, updated: 1 });
    expect(result.warnings).toContainEqual({ line, column: 'interests', code: 'many_interests', message: expect.any(String) });
    expect((await q<{ interest_slug: string }>('SELECT interest_slug FROM product_interest WHERE product_id = $1', [FIRST])).length).toBe(4);
  });
});

describe('synthetic guard in production', () => {
  it('rejects a product on a reserved test host even if validation were skipped', async () => {
    const prod = await createTestDb({ env: 'production' });
    const prodDb = createDb({ databaseUrl: prod.url, maxConnections: 1 });
    try {
      const brandId = (await prod.client.query<{ id: string }>(`INSERT INTO brand (name, url, platform) VALUES ('Real Co', 'https://realco.in', 'shopify') RETURNING id`)).rows[0]?.id ?? '';
      const row = {
        line: 2, id: null, brandId, sourceUrl: 'https://shop.example/p/1', name: 'x', pricePaise: 100, priceAsOf: '2026-11-30',
        category: null, ageMinMonths: null, ageMaxMonths: null, interests: [], occasions: [], material: '', pieces: '', availabilityNote: '',
        shortDescription: '', giftable: false, curatorBoost: 0
      };
      await expect(applyProductRows(prodDb.db, [row])).rejects.toThrow(/synthetic data is not allowed in production/);
      expect((await prod.client.query('SELECT count(*)::int AS n FROM product')).rows).toEqual([{ n: 0 }]);
    } finally {
      await prodDb.close();
      await prod.drop();
    }
  });
});

describe('brand sales import', () => {
  it('stores paise, and rejects an order already reported or repeated in the file', async () => {
    const p = (await q<{ id: string; brand_id: string }>('SELECT id, brand_id FROM product ORDER BY id LIMIT 1'))[0];
    const head = 'date,brand_id,product_id,order_ref,amount_inr';
    const ok = await importSalesCsv(db, `${head}\n2026-11-30,${p?.brand_id},${p?.id},ORD-77,1299.99\n`, T0);
    expect(ok).toEqual({ ok: true, inserted: 1 });
    expect(await q('SELECT amount_paise FROM brand_sales_report WHERE order_ref = $1', ['ORD-77'])).toEqual([{ amount_paise: '129999' }]);
    const again = await importSalesCsv(db, `${head}\n2026-11-30,${p?.brand_id},${p?.id},ORD-78,10\n2026-11-30,${p?.brand_id},${p?.id},ORD-77,10\n2026-11-30,${p?.brand_id},${p?.id},ORD-78,10\n`, T0);
    expect(again).toEqual({
      ok: false,
      errors: [expect.objectContaining({ line: 3, code: 'duplicate_order_ref' }), expect.objectContaining({ line: 4, code: 'duplicate_order_ref' })]
    });
    expect(await q(`SELECT count(*)::int AS n FROM brand_sales_report WHERE order_ref = 'ORD-78'`)).toEqual([{ n: 0 }]);
  });
  it('matches a product by its source_url (Q5), stores our id, and names unknown rows by line', async () => {
    const p = (await q<{ id: string; brand_id: string; source_url: string }>('SELECT id, brand_id, source_url FROM product ORDER BY id LIMIT 1'))[0];
    const head = 'date,brand_id,product_id,order_ref,amount_inr';
    const bad = await importSalesCsv(
      db,
      `${head}\n2026-11-30,${p?.brand_id},${p?.source_url},URL-1,10\n2026-11-30,${p?.brand_id},https://nowhere.example/x,URL-2,10\n`,
      T0
    );
    expect(bad).toEqual({ ok: false, errors: [expect.objectContaining({ line: 3, column: 'product_id', code: 'unknown_product' })] });
    expect(await q(`SELECT count(*)::int AS n FROM brand_sales_report WHERE order_ref LIKE 'URL-%'`)).toEqual([{ n: 0 }]);
    const ok = await importSalesCsv(db, `${head}\n2026-11-30,${p?.brand_id},${p?.source_url},URL-1,10\n2026-11-30,${p?.brand_id},${p?.id},URL-3,10\n`, T0);
    expect(ok).toEqual({ ok: true, inserted: 2 });
    expect(await q(`SELECT product_id FROM brand_sales_report WHERE order_ref IN ('URL-1', 'URL-3') ORDER BY order_ref`)).toEqual([
      { product_id: p?.id },
      { product_id: p?.id }
    ]);
  });
});
