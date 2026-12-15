// T08: the demo-data loader, and gate parity for every loaded product (plan sections 5.2, 5.3 and 5.5).
// The publish gate and the claim check in SQL (authoritative in production) must agree with the TypeScript copy in
// packages/core (used by the demo) for every product at every test instant.

import { compareIds, dayOf, DEMO_TIME_ZONE, fixedClock, PRODUCTION_TIME_ZONE } from '@wfk/core/clock';
import { makeSeed } from '@wfk/core/demo-data/seed';
import { assertedClaims, publishGate } from '@wfk/core/gate';
import type { Data, Product } from '@wfk/core/types';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/client';
import { demoUuid, loadDemoData, type LoadReport } from '../../src/demo-data/load';
import { createTestDb, type TestDb } from '../helpers/test-db';

/** 12:00 IST on 2026-12-01 (plan 5.2). At this instant and the offsets below, the UTC and IST days agree. */
const T0 = '2026-12-01T06:30:00.000Z';
const OFFSETS = [0, 10, 26];
const instantAt = (days: number) => new Date(Date.parse(T0) + days * 86_400_000);

/** The 10 gate keys core and SQL share; SQL adds `category` (plan 4.9, row 6). */
const SHARED_KEYS = ['name', 'photo', 'age', 'price', 'url', 'auth', 'profile', 'reasons', 'route', 'evidence'];

const data: Data = makeSeed(new Date(T0), { synthetic: true });

let testDb: TestDb;
let db: Db;
let close: () => Promise<void>;
let report: LoadReport;
let uuidOf: Map<string, string>;
let loaded: Product[];

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  ({ db, close } = createDb({ databaseUrl: testDb.url, maxConnections: 2, statementTimeoutMs: 60_000 }));
  report = await loadDemoData(db, data);
  const rows = await db.selectFrom('product').select(['id', 'legacy_ref']).execute();
  uuidOf = new Map(rows.map((r) => [r.legacy_ref ?? '', r.id]));
  loaded = data.products.filter((p) => uuidOf.has(p.id));
});
afterAll(async () => {
  await close();
  await testDb.drop();
});

/**
 * PD8: SQL reads only the latest approved profile; the demo reads the profile whatever its state. For a product whose
 * demo profile is a draft, the SQL answer equals the demo's answer with that profile removed.
 */
const asSqlSees = (p: Product): Data => {
  if (data.profiles[p.id]?.state !== 'draft') return data;
  const profiles = { ...data.profiles };
  delete profiles[p.id];
  return { ...data, profiles };
};

describe('test instants', () => {
  it('the UTC day and the India day agree at every instant (otherwise demo and SQL "today" differ)', () => {
    for (const k of OFFSETS) expect(dayOf(instantAt(k), DEMO_TIME_ZONE)).toBe(dayOf(instantAt(k), PRODUCTION_TIME_ZONE));
  });
});

describe('loader', () => {
  it('loads every product whose brand is on file, and skips only unpublished ones', () => {
    const brandIds = new Set(data.brands.map((b) => b.id));
    expect(loaded).toHaveLength(data.products.filter((p) => brandIds.has(p.brandId)).length);
    expect(report.skipped.length).toBe(data.products.length - loaded.length);
    for (const s of report.skipped) {
      expect(data.products.find((p) => p.id === s.legacyRef)?.status, s.legacyRef).not.toBe('published');
    }
    expect(report.rows.product).toBe(loaded.length);
  });

  it('gives each product an order-preserving uuid', () => {
    const sorted = loaded.map((p) => p.id).sort(compareIds);
    sorted.forEach((legacyRef, i) => expect(uuidOf.get(legacyRef)).toBe(demoUuid(0, i + 1)));
  });

  it('keeps every demo status, published ones included', async () => {
    const rows = await db.selectFrom('product').select(['legacy_ref', 'status']).execute();
    const status = new Map(rows.map((r) => [r.legacy_ref, r.status]));
    for (const p of loaded) expect(status.get(p.id), p.id).toBe(p.status);
  });

  it('removes every temporary value used to pass the gate', async () => {
    const temp = await db.selectFrom('asset').select('id').where('storage_key', 'like', 'demo/temporary/%').execute();
    expect(temp).toEqual([]);
    const tempEvidence = await db.selectFrom('evidence').select('id').where('claim_text', 'like', 'Temporary record%').execute();
    expect(tempEvidence).toEqual([]);
    const auth = await db
      .selectFrom('brand_authorisation as a')
      .innerJoin('brand as b', 'b.id', 'a.brand_id')
      .select(['b.name', 'a.expires_on'])
      .execute();
    for (const b of data.brands.filter((x) => x.authorisation)) {
      expect(auth.find((a) => a.name === b.name)?.expires_on, b.id).toBe(b.authorisation?.expiresOn.slice(0, 10));
    }
    const photos = await db.selectFrom('product').select(['legacy_ref', 'photo_asset_id']).execute();
    for (const r of photos) {
      const p = loaded.find((x) => x.id === r.legacy_ref);
      expect(r.photo_asset_id !== null, r.legacy_ref ?? '').toBe(!!(p?.photo ?? '').trim());
    }
  });

  it('keeps every product field that search and the gate read, money exact', async () => {
    const rows = await db
      .selectFrom('product as p')
      .leftJoin('product_interest as i', 'i.product_id', 'p.id')
      .select((eb) => [
        'p.legacy_ref',
        'p.price_paise',
        'p.price_as_of',
        'p.category_slug',
        'p.age_min_months',
        'p.age_max_months',
        'p.giftable',
        'p.curator_boost',
        'p.personalisation_note',
        'p.sponsored_until',
        'p.material',
        'p.short_description',
        'p.synthetic',
        sql<string>`app_today(p.last_checked_at)::text`.as('checked_day'),
        eb.fn.coalesce(sql<string[]>`array_agg(i.interest_slug ORDER BY i.interest_slug) FILTER (WHERE i.interest_slug IS NOT NULL)`, sql<string[]>`'{}'`).as('interests')
      ])
      .groupBy('p.id')
      .execute();
    expect(rows).toHaveLength(loaded.length);
    for (const r of rows) {
      const p = loaded.find((x) => x.id === r.legacy_ref);
      if (!p) throw new Error(`unexpected product ${String(r.legacy_ref)}`);
      expect({ ...r, price: r.price_paise / 100 }, p.id).toEqual({
        legacy_ref: p.id,
        price_paise: r.price_paise,
        price: p.price,
        price_as_of: p.priceAsOf.slice(0, 10),
        category_slug: p.category,
        age_min_months: p.ageMin,
        age_max_months: p.ageMax,
        giftable: p.giftable,
        curator_boost: p.boost,
        personalisation_note: p.personalisation ?? null,
        sponsored_until: p.sponsored?.until.slice(0, 10) ?? null,
        material: p.material,
        short_description: p.shortDesc,
        synthetic: p.synthetic === true,
        checked_day: p.lastCheckedAt.slice(0, 10),
        interests: [...p.interests].sort()
      });
    }
  });

  it('refuses to load twice', async () => {
    await expect(loadDemoData(db, data)).rejects.toThrow('the catalogue is not empty');
  });
});

describe('gate parity with packages/core', () => {
  it.each(OFFSETS)('every shared gate check agrees for every product at T0 + %i days', async (offset) => {
    const at = instantAt(offset);
    const { rows } = await sql<{ legacy_ref: string; key: string; ok: boolean }>`
      SELECT p.legacy_ref, g.key, g.ok FROM product p, publish_gate_at(p.id, ${at.toISOString()}::timestamptz) g`.execute(db);
    const sqlGate = new Map(rows.map((r) => [`${r.legacy_ref}/${r.key}`, r.ok]));
    const differences: string[] = [];
    for (const p of loaded) {
      for (const g of publishGate(asSqlSees(p), p, fixedClock(at))) {
        if (!SHARED_KEYS.includes(g.key)) continue;
        const ok = sqlGate.get(`${p.id}/${g.key}`);
        if (ok !== g.ok) differences.push(`${p.id} ${g.key}: demo ${g.ok}, sql ${String(ok)}`);
      }
      if (sqlGate.get(`${p.id}/category`) !== true) differences.push(`${p.id} category: sql not ok`);
    }
    expect(differences).toEqual([]);
    expect(loaded.length).toBeGreaterThan(200);
  });

  it('asserted claims agree for every product', async () => {
    const { rows } = await sql<{ legacy_ref: string; claims: string[] }>`
      SELECT legacy_ref, asserted_claims(id)::text[] AS claims FROM product`.execute(db);
    const differences: string[] = [];
    for (const r of rows) {
      const p = loaded.find((x) => x.id === r.legacy_ref);
      if (!p) continue;
      const d = asSqlSees(p);
      const demo = [...assertedClaims(p, d.profiles[p.id]).claims].sort();
      if (JSON.stringify(demo) !== JSON.stringify([...r.claims].sort())) {
        differences.push(`${p.id}: demo ${demo.join(',')}, sql ${r.claims.join(',')}`);
      }
    }
    expect(differences).toEqual([]);
  });
});
