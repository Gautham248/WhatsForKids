// T09: the Postgres readers. The snapshot PgCatalogueReader builds equals the demo's snapshotFromData at the same
// instant (plan 5.4 step A, which also proves visibility parity), and the product page shows only what is visible
// and only current evidence.

import { dayOf, fixedClock, PRODUCTION_TIME_ZONE } from '@wfk/core/clock';
import { makeSeed } from '@wfk/core/demo-data/seed';
import { snapshotFromData, type CatalogueSnapshot } from '@wfk/core/snapshot';
import type { Data } from '@wfk/core/types';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/client';
import { captureLogs } from '../../src/log';
import { ID_KIND, idMap, loadDemoData } from '../../src/demo-data/load';
import { pgCatalogueReader, readSnapshot } from '../../src/readers/catalogue';
import { photoUrl, pgProductReader } from '../../src/readers/product';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = '2026-12-01T06:30:00.000Z';
const OFFSETS = [0, 10, 26];
const instantAt = (days: number) => new Date(Date.parse(T0) + days * 86_400_000);
const data: Data = makeSeed(new Date(T0), { synthetic: true });

let testDb: TestDb;
let db: Db;
let close: () => Promise<void>;
/** uuid -> demo id, for every kind the loader maps. */
let demoIdOf: Map<string, string>;

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  ({ db, close } = createDb({ databaseUrl: testDb.url, maxConnections: 3, statementTimeoutMs: 60_000 }));
  await loadDemoData(db, data);
  const rows = await db.selectFrom('product').select(['id', 'legacy_ref']).execute();
  const productIds = new Set(rows.map((r) => r.legacy_ref));
  const maps = [
    new Map(rows.map((r) => [r.legacy_ref ?? '', r.id])),
    idMap(data.brands.map((b) => b.id), ID_KIND.brand),
    idMap(data.reasons.filter((r) => productIds.has(r.productId)).map((r) => r.id), ID_KIND.reason),
    idMap(data.evidence.filter((e) => productIds.has(e.productId)).map((e) => e.id), ID_KIND.evidence)
  ];
  demoIdOf = new Map(maps.flatMap((m) => [...m].map(([demo, uuid]) => [uuid, demo] as const)));
});
afterAll(async () => {
  await close();
  await testDb.drop();
});

const demo = (uuid: string) => {
  const id = demoIdOf.get(uuid);
  if (!id) throw new Error(`no demo id for ${uuid}`);
  return id;
};

/** A snapshot in comparable form: demo ids, sorted lists, only the fields step A compares. */
const comparable = (snap: CatalogueSnapshot, rename: (id: string) => string) => ({
  today: snap.today,
  products: snap.products
    .map((p) => ({
      id: rename(p.id),
      brandId: rename(p.brandId),
      category: p.category,
      ageMin: p.ageMin,
      ageMax: p.ageMax,
      price: p.price,
      interests: [...p.interests].sort(),
      giftable: p.giftable,
      boost: p.boost,
      personalisation: p.personalisation !== undefined,
      sponsoredUntil: p.sponsored?.until ?? null
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1)),
  reasons: [...snap.reasons.values()]
    .flat()
    .map((r) => ({ id: rename(r.id), productId: rename(r.productId), tag: r.tag, interest: r.interest ?? null, text: r.text }))
    .sort((a, b) => (a.id < b.id ? -1 : 1)),
  evidence: [...snap.evidence.values()]
    .flat()
    .map((e) => ({ id: rename(e.id), productId: rename(e.productId), type: e.type, claimText: e.claimText, issuedOn: e.issuedOn, expiresOn: e.expiresOn }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
});

describe('PgCatalogueReader snapshot equals the demo snapshot', () => {
  it.each(OFFSETS)('at T0 + %i days', async (offset) => {
    const at = instantAt(offset);
    const pg = comparable(await readSnapshot(db, at), demo);
    const mem = comparable(snapshotFromData(data, fixedClock(at)), (id) => id);
    expect(pg.products.map((p) => p.id)).toEqual(mem.products.map((p) => p.id));
    expect(pg).toEqual(mem);
    expect(pg.products.length).toBeGreaterThan(150);
  });

  it('the product set changes over time (the instants test something)', async () => {
    const counts = await Promise.all(OFFSETS.map(async (k) => (await readSnapshot(db, instantAt(k))).products.length));
    expect(new Set(counts).size).toBeGreaterThan(1);
  });
});

describe('caching', () => {
  it('reuses the snapshot for the same version and India day, and rebuilds on a new day or version', async () => {
    let clock = 0;
    const reader = pgCatalogueReader(db, { now: () => clock });
    const a = await reader.snapshot(instantAt(0));
    expect(await reader.snapshot(new Date(Date.parse(T0) + 3 * 3_600_000))).toBe(a); // 3 hours later, same day
    const nextDay = await reader.snapshot(instantAt(1));
    expect(nextDay).not.toBe(a);
    await db.updateTable('ops_setting').set({ limit_vague: 6 }).execute(); // bumps the catalogue version
    expect(await reader.snapshot(instantAt(1))).toBe(nextDay); // version read is trusted for 2 seconds
    clock += 2_000;
    const bumped = await reader.snapshot(instantAt(1));
    expect(bumped).not.toBe(nextDay);
    expect(bumped.version).toBe(nextDay.version + 1);
  });

  it('turns that arrive during a rebuild share it: one build per version bump per process (plan 11.8)', async () => {
    const reader = pgCatalogueReader(db);
    const capture = captureLogs();
    try {
      const snaps = await Promise.all(Array.from({ length: 20 }, () => reader.snapshot(instantAt(0))));
      expect(new Set(snaps).size).toBe(1);
      expect(capture.lines.filter((l) => l.event === 'snapshot_built')).toHaveLength(1);
    } finally {
      capture.restore();
    }
  });

  it('the reader day equals app_today(), including at the India midnight boundary', async () => {
    for (const iso of ['2026-12-01T18:29:59.999Z', '2026-12-01T18:30:00.000Z', '2027-03-31T23:59:59Z', '2026-12-31T18:30:00Z']) {
      const { rows } = await sql<{ d: string }>`SELECT app_today(${iso}::timestamptz)::text AS d`.execute(db);
      expect(dayOf(new Date(iso), PRODUCTION_TIME_ZONE), iso).toBe(rows[0]?.d);
    }
  });
});

describe('PgProductReader', () => {
  const uuidOf = (legacyRef: string) => {
    for (const [uuid, id] of demoIdOf) if (id === legacyRef) return uuid;
    throw new Error(`no uuid for ${legacyRef}`);
  };

  it('returns the page of a visible product with its current evidence only', async () => {
    const p = data.products.find((x) => x.id === 'p-rainbow-stacker');
    if (!p) throw new Error('fixture missing');
    const page = await pgProductReader(db).page(uuidOf(p.id), instantAt(0));
    expect(page).toMatchObject({
      name: p.name,
      price: p.price,
      ageMin: p.ageMin,
      ageMax: p.ageMax,
      category: p.category,
      shortDescription: p.shortDesc,
      route: { kind: data.routes[p.id]?.kind, disclosure: data.routes[p.id]?.disclosure }
    });
    expect(page?.photoUrl).toMatch(/^\/img\/[0-9a-f-]{36}$/);
    expect(page?.profile.intro).toBe(data.profiles[p.id]?.intro);
    expect(page?.whatWeChecked.map((e) => e.type).sort()).toEqual(['age_suitability', 'material', 'safety_cert']);
  });

  it('returns null once the product is hidden (its safety record expires on day 25)', async () => {
    expect(await pgProductReader(db).page(uuidOf('p-rainbow-stacker'), instantAt(26))).toBeNull();
  });

  it('returns null for an unpublished product, an unknown id and a malformed id', async () => {
    const reader = pgProductReader(db);
    const draft = data.products.find((x) => x.status !== 'published' && [...demoIdOf.values()].includes(x.id));
    if (!draft) throw new Error('fixture missing');
    expect(await reader.page(uuidOf(draft.id), instantAt(0))).toBeNull();
    expect(await reader.page('00000000-0000-4000-8000-ffffffffffff', instantAt(0))).toBeNull();
    expect(await reader.page("1' OR '1'='1", instantAt(0))).toBeNull();
  });

  it('every product in the snapshot has a page, and the page agrees with the snapshot', async () => {
    const at = instantAt(10);
    const snap = await readSnapshot(db, at);
    const reader = pgProductReader(db);
    for (const p of snap.products) {
      const page = await reader.page(p.id, at);
      expect(page, demo(p.id)).not.toBeNull();
      expect(page?.price).toBe(p.price);
      expect(page?.whatWeChecked.map((e) => e.id).sort()).toEqual((snap.evidence.get(p.id) ?? []).map((e) => e.id).sort());
    }
  });

  it('an expired record shows no line, in the snapshot or on the page (no record, no line)', async () => {
    // The demo data has no visible product with an expired record, so add one: an expired developmental record for
    // a product that asserts no developmental claim, so the product itself stays visible.
    const at = instantAt(0);
    const target = (await readSnapshot(db, at)).products.find((p) => demo(p.id) === 'p-rainbow-stacker');
    if (!target) throw new Error('fixture missing');
    const approver = await db.selectFrom('app_user').select('id').executeTakeFirstOrThrow();
    const expired = await db
      .insertInto('evidence')
      .values({
        product_id: target.id,
        claim_type: 'developmental',
        claim_text: 'Expired test record',
        issued_on: '2025-01-01',
        expires_on: '2026-11-30',
        approver_id: approver.id,
        approved_at: '2025-01-01T00:00:00Z',
        status: 'approved'
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    try {
      const snap = await readSnapshot(db, at);
      expect(snap.byId.has(target.id)).toBe(true);
      expect((snap.evidence.get(target.id) ?? []).map((e) => e.id)).not.toContain(expired.id);
      const page = await pgProductReader(db).page(target.id, at);
      expect(page?.whatWeChecked.map((e) => e.id)).not.toContain(expired.id);
    } finally {
      await db.deleteFrom('evidence').where('id', '=', expired.id).execute();
    }
  });

  it('photo URLs carry the asset id only', () => {
    expect(photoUrl('abc')).toBe('/img/abc');
  });
});
