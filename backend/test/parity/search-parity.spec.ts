// T10: search parity (plan 5.4). For every ranking case at T0 + 0, 10 and 26 days, core runs once over the demo's
// in-memory snapshot and once over the snapshot PgCatalogueReader reads from Postgres (ids renamed back to demo ids),
// with the settings each side stores. Zero differences are allowed. On a difference the test writes
// backend/parity-report.json; `npx tsx backend/scripts/parity-report.ts backend/parity-report.json` prints it.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialChat, runTurnWith, type Chat, type TurnContext } from '@wfk/core/chat';
import { compareIds, fixedClock } from '@wfk/core/clock';
import { makeSeed } from '@wfk/core/demo-data/seed';
import { clearRankCache, RANK_WEIGHTS, searchCatalogue, type SearchResult } from '@wfk/core/rank';
import { snapshotFromData, type CatalogueSnapshot, type SearchSettings } from '@wfk/core/snapshot';
import type { Data } from '@wfk/core/types';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeRankingCases, type RankCase } from '../../../apps/demo/scripts/ranking-cases';
import { createDb, type Db } from '../../src/db/client';
import { BACKEND_DIR } from '../../src/db/migrations';
import { ID_KIND, idMap, loadDemoData } from '../../src/demo-data/load';
import { readSnapshot } from '../../src/readers/catalogue';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = '2026-12-01T06:30:00.000Z';
const OFFSETS = [0, 10, 26];
const instantAt = (days: number) => new Date(Date.parse(T0) + days * 86_400_000);
const REPORT_FILE = join(BACKEND_DIR, 'parity-report.json');
/**
 * Decision Q4: production defaults ops_setting.sponsored_on to false, the demo to true. Parity sets the flag
 * explicitly on both sides, so the comparison never depends on either default and the sponsored cases still run.
 */
const SPONSORED_ON = true;

/** The demo data exactly as ranking-eval runs it: synthetic catalogue, no model, clock fixed by the test. */
const BASE: Data = (() => {
  const d = makeSeed(new Date(T0), { synthetic: true });
  d.ops.clockOffsetDays = 0;
  d.ops.llmDisabled = true;
  d.ops.parserModel = 'simulated';
  d.ops.sponsoredOn = SPONSORED_ON;
  return d;
})();
const CASES: RankCase[] = makeRankingCases(new Date(T0));

type Difference = { step: 'A' | 'B'; caseId: string; offset: number; field: string; demo: unknown; postgres: unknown };

let testDb: TestDb;
let db: Db;
let close: () => Promise<void>;
let demoIdOf: Map<string, string>;
let pgSettings: TurnContext['settings'];
const differences: Difference[] = [];

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  ({ db, close } = createDb({ databaseUrl: testDb.url, maxConnections: 2, statementTimeoutMs: 60_000 }));
  await loadDemoData(db, BASE);
  const rows = await db.selectFrom('product').select(['id', 'legacy_ref']).execute();
  const loaded = new Set(rows.map((r) => r.legacy_ref));
  const maps = [
    new Map(rows.map((r) => [r.legacy_ref ?? '', r.id])),
    idMap(BASE.brands.map((b) => b.id), ID_KIND.brand),
    idMap(BASE.reasons.filter((r) => loaded.has(r.productId)).map((r) => r.id), ID_KIND.reason),
    idMap(BASE.evidence.filter((e) => loaded.has(e.productId)).map((e) => e.id), ID_KIND.evidence)
  ];
  demoIdOf = new Map(maps.flatMap((m) => [...m].map(([demo, uuid]) => [uuid, demo] as const)));
  await db.updateTable('ops_setting').set({ sponsored_on: SPONSORED_ON }).execute();
  // The backend reads its settings from ops_setting; the model is off in parity runs, as in ranking-eval.
  const ops = await db.selectFrom('ops_setting').selectAll().executeTakeFirstOrThrow();
  pgSettings = {
    guestCap: ops.guest_chat_cap,
    userCap: ops.user_chat_cap,
    guestDailyCap: ops.guest_daily_cap,
    limitSpecific: ops.limit_specific,
    limitVague: ops.limit_vague,
    sponsoredOn: ops.sponsored_on,
    llmDisabled: true,
    parserModel: 'simulated'
  };
});
afterAll(async () => {
  if (differences.length) writeFileSync(REPORT_FILE, `${JSON.stringify(differences, null, 2)}\n`);
  await close();
  await testDb.drop();
});

const demoId = (uuid: string) => {
  const id = demoIdOf.get(uuid);
  if (!id) throw new Error(`no demo id for ${uuid}`);
  return id;
};

/** The Postgres snapshot with every id renamed to its demo id. Product order stays uuid order (= ordinal demo order). */
const asDemo = (snap: CatalogueSnapshot): CatalogueSnapshot => {
  const products = snap.products.map((p) => ({ ...p, id: demoId(p.id), brandId: demoId(p.brandId) }));
  const rekey = <T extends { id: string; productId: string }>(m: ReadonlyMap<string, readonly T[]>) =>
    new Map([...m].map(([pid, list]) => [demoId(pid), list.map((x) => ({ ...x, id: demoId(x.id), productId: demoId(x.productId) }))]));
  return { ...snap, products, byId: new Map(products.map((p) => [p.id, p])), reasons: rekey(snap.reasons), evidence: rekey(snap.evidence) };
};

/** An outcome computed over the uuid snapshot, with every product and reason id renamed to its demo id. */
const outcomeAsDemo = (o: ReturnType<typeof runCase>): ReturnType<typeof runCase> => {
  const rename = (id: string) => demoIdOf.get(id) ?? id;
  const result = o.result && {
    ...o.result,
    ranked: o.result.ranked.map((x) => ({ ...x, id: rename(x.id), reason: x.reason && { ...x.reason, id: rename(x.reason.id) } }))
  };
  return 'cards' in o
    ? { ...o, result, cards: o.cards.map(rename), second: o.second?.map(rename) }
    : { ...o, result };
};

/** What step B compares (plan 5.4 table). */
const resultView = (r: SearchResult | undefined) =>
  r && {
    ranked: r.ranked.map((x) => ({
      id: x.id,
      score: x.score,
      parts: x.parts,
      reason: x.reason ? { id: x.reason.id, tag: x.reason.tag, text: x.reason.text } : null,
      reasonWhy: x.reasonWhy,
      sponsored: x.sponsored ?? false,
      backfill: x.backfill ?? false
    })),
    relax: r.relax.map((x) => ({ label: x.label, patch: x.patch, n: x.n })),
    funnel: r.funnel,
    total: r.total,
    limit: r.limit,
    key: r.key.replace(/^v\d+:/, 'vV:')
  };

const runCase = (c: RankCase, snap: CatalogueSnapshot, ctx: TurnContext, at: Date) => {
  clearRankCache();
  const settings: SearchSettings = ctx.settings;
  if (c.slots) {
    // Boundary cases isolate the price filter, as in ranking-eval (caps set to 99).
    const weights = c.expect.boundary ? { ...RANK_WEIGHTS, maxPerBrand: 99, maxPerCategory: 99 } : RANK_WEIGHTS;
    return { result: resultView(searchCatalogue(snap, c.slots, [], settings, weights)) };
  }
  const event = { kind: 'text' as const, text: c.text ?? '' };
  const first = runTurnWith(ctx, snap, initialChat(), event, at);
  const chat: Chat = first.chat;
  const last = chat.msgs[chat.msgs.length - 1];
  const out = {
    result: resultView(chat.info?.result),
    slots: chat.slots,
    text: last?.text,
    cards: last?.cards ?? [],
    pills: (last?.pills ?? []).map((p) => p.label),
    groups: (last?.groups ?? []).map((g) => g.key),
    second: undefined as string[] | undefined
  };
  if (c.expect.repeat) out.second = runTurnWith(ctx, snap, chat, event, at).chat.info?.result?.ranked.map((r) => r.id) ?? [];
  return out;
};

/** Every leaf that differs, as a field path. */
const diff = (a: unknown, b: unknown, path: string, out: { field: string; demo: unknown; postgres: unknown }[]) => {
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k, out);
    return;
  }
  out.push({ field: path, demo: a, postgres: b });
};

describe('search parity: demo and Postgres give the same answers', () => {
  it('covers the ranking cases', () => {
    expect(CASES.length).toBeGreaterThan(40);
  });

  it('sets the sponsored switch explicitly on both sides, and the paid slot is exercised (Q4)', () => {
    expect(BASE.ops.sponsoredOn).toBe(SPONSORED_ON);
    expect(pgSettings.sponsoredOn).toBe(SPONSORED_ON);
    const snap = snapshotFromData(BASE, fixedClock(instantAt(0)));
    const ctx: TurnContext = { signedIn: false, settings: BASE.ops, childProfiles: [] };
    const paid = CASES.filter((c) => runCase(c, snap, ctx, instantAt(0)).result?.ranked.some((r) => r.sponsored));
    expect(paid.length).toBeGreaterThan(0);
  });

  it.each(OFFSETS)('every case at T0 + %i days', async (offset) => {
    const at = instantAt(offset);
    const demoSnap = snapshotFromData(BASE, fixedClock(at));
    // Production ranks over uuids, so the Postgres side does too (tie-breaks then see uuids); only the outcome is
    // renamed back to demo ids for the comparison.
    const pgRaw = await readSnapshot(db, at);
    const pgSnap = asDemo(pgRaw);

    // Step A first: a different snapshot explains most step B differences.
    const a: { field: string; demo: unknown; postgres: unknown }[] = [];
    diff(
      demoSnap.products.map((p) => p.id).sort(),
      pgSnap.products.map((p) => p.id).sort(),
      'snapshot.productIds',
      a
    );
    differences.push(...a.map((d) => ({ step: 'A' as const, caseId: '(snapshot)', offset, ...d })));

    const demoCtx: TurnContext = { signedIn: false, settings: BASE.ops, childProfiles: [] };
    const pgCtx: TurnContext = { signedIn: false, settings: pgSettings, childProfiles: [] };
    let found = a.length;
    for (const c of CASES) {
      const b: { field: string; demo: unknown; postgres: unknown }[] = [];
      diff(runCase(c, demoSnap, demoCtx, at), outcomeAsDemo(runCase(c, pgRaw, pgCtx, at)), '', b);
      differences.push(...b.map((d) => ({ step: 'B' as const, caseId: c.id, offset, ...d })));
      found += b.length;
    }
    expect(found, `differences at T0 + ${offset} days (see backend/parity-report.json)`).toBe(0);
  });

  // Plan 5.6 break 5. Today's ids sort the same under localeCompare and byte order, so no case result can show the
  // difference; this pins core's tie-break to the byte order Postgres uses, on ids where the two orders disagree.
  it("core's id tie-break orders ids exactly as Postgres does (byte order)", async () => {
    const ids = ['p-b', 'P-a', 'p_a', 'p-A', 'p-10', 'p-9', 'syn-c1-001', 'Syn-c0-002', 'ä-x', 'a-x'];
    const { rows } = await sql<{ id: string }>`SELECT id FROM unnest(${ids}::text[]) AS id ORDER BY id COLLATE "C"`.execute(db);
    expect([...ids].sort(compareIds)).toEqual(rows.map((r) => r.id));
  });

  it('the cases produce results (the comparison is not vacuous)', async () => {
    const snap = asDemo(await readSnapshot(db, instantAt(0)));
    const pgCtx: TurnContext = { signedIn: false, settings: pgSettings, childProfiles: [] };
    const withResults = CASES.filter((c) => (runCase(c, snap, pgCtx, instantAt(0)).result?.ranked.length ?? 0) > 0);
    expect(withResults.length).toBeGreaterThan(30);
  });
});
