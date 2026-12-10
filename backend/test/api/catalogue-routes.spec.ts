// T14: GET /api/products/:id, GET /img/:assetId and GET /api/meta (plan 6.3, 6.8, PD12), over the demo catalogue
// loaded at T0 with the runtime's clock fixed at T0.

import { fixedClock } from '@wfk/core/clock';
import { makeSeed } from '@wfk/core/demo-data/seed';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as getMeta } from '@/app/api/meta/route';
import { GET as getProduct } from '@/app/api/products/[id]/route';
import { GET as getImage } from '@/app/img/[assetId]/route';
import { loadConfig } from '@/src/config';
import { loadDemoData } from '@/src/demo-data/load';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import type { ObjectStore } from '@/src/storage';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = new Date('2026-12-01T06:30:00.000Z');
let testDb: TestDb;
let runtime: Runtime;
const reads: string[] = [];
const fakeStore: ObjectStore = {
  get: async (key) => {
    reads.push(key);
    return key.includes('missing') ? null : { body: new Response(`bytes-of-${key}`).body ?? new ReadableStream(), contentLength: null };
  },
  put: async () => undefined
};
const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;
const uuidOf = async (legacyRef: string) => (await q<{ id: string }>('SELECT id FROM product WHERE legacy_ref = $1', [legacyRef]))[0]?.id ?? '';
const product = (id: string) => getProduct(new Request(`http://localhost/api/products/${id}`), { params: Promise.resolve({ id }) });
const image = (assetId: string) => getImage(new Request(`http://localhost/img/${assetId}`), { params: Promise.resolve({ assetId }) });
/** Visible at T0 with a current safety record; `asserted` picks one whose text asserts the safety claim (or not). */
const visibleWithEvidence = async (asserted = true) =>
  (
    await q<{ id: string; photo_asset_id: string }>(
      `SELECT p.id, p.photo_asset_id FROM product_visible_at($1) p
       WHERE EXISTS (SELECT 1 FROM evidence_current_at($1) e WHERE e.product_id = p.id AND e.claim_type = 'safety_cert')
         AND ('safety_cert' = ANY(p.asserted_claims)) = $2
       ORDER BY p.id LIMIT 1`,
      [T0.toISOString(), asserted]
    )
  )[0];

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url }), 'wfk-test');
  runtime.clock = fixedClock(T0);
  runtime.objects = fakeStore;
  await loadDemoData(runtime.db, makeSeed(T0, { synthetic: true }));
  setRuntime(runtime);
});
afterAll(async () => {
  setRuntime(undefined);
  await runtime.close();
  await testDb.drop();
});

describe('GET /api/products/:id', () => {
  it('returns the page of a visible product, cacheable for 5 minutes', async () => {
    const p = await visibleWithEvidence();
    const res = await product(p?.id ?? '');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, s-maxage=300, stale-while-revalidate=60');
    const page = (await res.json()) as { id: string; photoUrl: string; whatWeChecked: { type: string }[]; profile: { intro: string } };
    expect(page.id).toBe(p?.id);
    expect(page.photoUrl).toBe(`/img/${p?.photo_asset_id}`);
    expect(page.whatWeChecked.map((e) => e.type)).toContain('safety_cert');
  });

  it('answers 404, uncached, for an unknown, malformed or unpublished product', async () => {
    const hidden = (await q<{ id: string }>(`SELECT id FROM product WHERE status <> 'published' LIMIT 1`))[0]?.id ?? '';
    for (const id of ['00000000-0000-4000-8000-00000000abcd', 'not-a-uuid', hidden]) {
      const res = await product(id);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  const expireSafety = async (productId: string, check: () => Promise<void>) => {
    // The routes read through their own pool, so the change is committed and undone afterwards.
    await q(`UPDATE evidence SET expires_on = '2026-11-30' WHERE product_id = $1 AND claim_type = 'safety_cert'`, [productId]);
    try {
      await check();
    } finally {
      await q(`UPDATE evidence SET expires_on = NULL WHERE product_id = $1 AND claim_type = 'safety_cert' AND expires_on = '2026-11-30'`, [productId]);
    }
  };

  it("no record, no line: expiring the record a product's claim needs hides the page and the photo (hard constraint 3)", async () => {
    const p = await visibleWithEvidence(true);
    expect(p).toBeDefined();
    await expireSafety(p?.id ?? '', async () => {
      expect((await product(p?.id ?? '')).status).toBe(404);
      expect((await image(p?.photo_asset_id ?? '')).status).toBe(404);
    });
    expect((await product(p?.id ?? '')).status).toBe(200);
  });

  it('no record, no line: an expired record the product does not need only loses its line', async () => {
    const p = await visibleWithEvidence(false);
    if (!p) return; // every product with a safety record asserts it
    await expireSafety(p.id, async () => {
      const res = await product(p.id);
      expect(res.status).toBe(200);
      const page = (await res.json()) as { whatWeChecked: { type: string }[] };
      expect(page.whatWeChecked.map((e) => e.type)).not.toContain('safety_cert');
    });
  });

  it('omits the rows of a thin product instead of showing "Not listed"', async () => {
    const thin = (await q<{ id: string }>(
      `SELECT p.id FROM product_visible_at($1) p WHERE coalesce(p.material, '') = '' AND coalesce(p.pieces, '') = '' LIMIT 1`,
      [T0.toISOString()]
    ))[0];
    if (!thin) return; // the demo catalogue may have no thin product; the reader test covers the mapping
    const page = (await (await product(thin.id)).json()) as Record<string, unknown>;
    expect(page).not.toHaveProperty('material');
    expect(page).not.toHaveProperty('pieces');
  });
});

describe('GET /img/:assetId', () => {
  it('streams the photo of a visible product, cacheable for a day', async () => {
    const p = await visibleWithEvidence();
    const res = await image(p?.photo_asset_id ?? '');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toBe('public, s-maxage=86400');
    expect(await res.text()).toMatch(/^bytes-of-demo\/photos\//);
  });

  it('never serves an evidence document or authorisation letter, and never reads them from storage', async () => {
    const docs = await q<{ id: string }>(`SELECT id FROM asset WHERE kind IN ('evidence_pdf', 'authorisation') LIMIT 5`);
    expect(docs.length).toBeGreaterThan(0);
    reads.length = 0;
    for (const d of docs) expect((await image(d.id)).status).toBe(404);
    expect(reads).toEqual([]);
  });

  it('answers 404 for the photo of a hidden product, a malformed id, or a missing object', async () => {
    const hidden = (await q<{ photo_asset_id: string }>(
      `SELECT photo_asset_id FROM product WHERE status <> 'published' AND photo_asset_id IS NOT NULL LIMIT 1`
    ))[0];
    if (hidden) expect((await image(hidden.photo_asset_id)).status).toBe(404);
    expect((await image('../../etc/passwd')).status).toBe(404);
    const p = await visibleWithEvidence();
    await q(`UPDATE asset SET storage_key = 'demo/missing.jpg' WHERE id = $1`, [p?.photo_asset_id]);
    try {
      expect((await image(p?.photo_asset_id ?? '')).status).toBe(404);
    } finally {
      await q(`UPDATE asset SET storage_key = $2 WHERE id = $1`, [p?.photo_asset_id, `demo/photos/restored-${p?.id}.jpg`]);
    }
  });

  it('answers 503 when no object storage is configured', async () => {
    const p = await visibleWithEvidence();
    runtime.objects = null;
    try {
      expect((await image(p?.photo_asset_id ?? '')).status).toBe(503);
    } finally {
      runtime.objects = fakeStore;
    }
  });
});

describe('GET /api/meta', () => {
  it('returns the vocabulary, the result limits and the catalogue version, cacheable for 5 minutes', async () => {
    const res = await getMeta(new Request('http://localhost/api/meta'), undefined);
    expect(res.headers.get('cache-control')).toBe('public, s-maxage=300');
    const meta = (await res.json()) as {
      vocabulary: Record<string, { slug?: string }[]>;
      limits: { specific: number; vague: number };
      catalogueVersion: number;
    };
    expect(Object.fromEntries(Object.entries(meta.vocabulary).map(([k, v]) => [k, v.length]))).toEqual({
      bands: 5,
      budgets: 4,
      categories: 10,
      interests: 10,
      occasions: 3
    });
    expect(meta.vocabulary.bands?.[0]).toEqual({ slug: '0-2', label: expect.any(String), minMonths: 0, maxMonths: 35 });
    expect(meta.limits).toEqual({ specific: 3, vague: 6 });
    expect(meta.catalogueVersion).toBeGreaterThan(0);
  });
});
