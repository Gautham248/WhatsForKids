// T15: GET /out/:id (plan 6.7), the redirect event (7.1), the metrics views (7.2, 7.3) and the turn counters.
// Demo catalogue loaded at T0; the runtime's clock is moved by each test as needed.

import { fixedClock } from '@wfk/core/clock';
import { makeSeed } from '@wfk/core/demo-data/seed';
import type { Data } from '@wfk/core/types';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chatMetrics } from '../../../apps/demo/lib/admin';
import { POST as postTurn } from '@/app/api/chat/turn/route';
import { GET as getOut } from '@/app/out/[id]/route';
import { loadConfig } from '@/src/config';
import { loadDemoData } from '@/src/demo-data/load';
import { captureLogs } from '@/src/log';
import { destinationOf, slotsFromParam } from '@/src/out/handle';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { readOpsSettings } from '@/src/stores/ops-settings';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = new Date('2026-12-01T06:30:00.000Z');
const SID = 'sessionAAAAAAAAAAAAAAA';
const OTHER_SID = 'sessionBBBBBBBBBBBBBBB';
const CHAT = 'c_chatAAAAAAAAAAAAAAAAAA';
const OTHER_CHAT = 'c_chatBBBBBBBBBBBBBBBBBB';
let testDb: TestDb;
let runtime: Runtime;
let product: { id: string; route_id: string; url: string };

const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const out = async (id: string, query = '', { sid = SID as string | null, when = T0 } = {}) => {
  runtime.clock = fixedClock(when);
  const headers: Record<string, string> = sid ? { cookie: `wfk_sid=${sid}` } : {};
  return getOut(new Request(`http://localhost/out/${id}${query}`, { headers }), { params: Promise.resolve({ id }) });
};
const events = () =>
  q<{ id: string; product_id: string; position: number | null; session_id: string | null; chat_id: string | null; source: string; sponsored: boolean; slots: unknown }>(
    'SELECT id, product_id, position, session_id, chat_id, source, sponsored, slots FROM redirect_event ORDER BY at, id'
  );

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url }), 'wfk-test');
  await loadDemoData(runtime.db, makeSeed(T0, { synthetic: true }));
  runtime.ops = { get: () => readOpsSettings(runtime.db) };
  setRuntime(runtime);
  product = (
    await q<{ id: string; route_id: string; url: string }>(
      `SELECT p.id, r.id AS route_id, r.url FROM product_visible_at($1) p
       JOIN purchase_route r ON r.product_id = p.id AND r.status = 'active' ORDER BY p.id LIMIT 1`,
      [T0.toISOString()]
    )
  )[0] ?? { id: '', route_id: '', url: '' };
  await q(`INSERT INTO session (id, ip_hash, device_hash) VALUES ($1, 'ip', 'dev'), ($2, 'ip2', 'dev2')`, [SID, OTHER_SID]);
  await q(`INSERT INTO chat (id, session_id, turn_count, started_at) VALUES ($1, $2, 1, $5), ($3, $4, 1, $5)`, [CHAT, SID, OTHER_CHAT, OTHER_SID, T0]);
});
afterAll(async () => {
  setRuntime(undefined);
  await runtime.close();
  await testDb.drop();
});
beforeEach(async () => {
  await q('DELETE FROM redirect_event');
  await q(`UPDATE purchase_route SET terms = '{}' WHERE id = $1`, [product.route_id]);
  await q(`UPDATE product SET sponsored_until = NULL WHERE id = $1`, [product.id]);
});

describe('GET /out/:id', () => {
  it('redirects to the stored route exactly, uncached, whatever the request carries (hard constraint 6)', async () => {
    const res = await out(product.id, '?pos=2&url=https://evil.example/&dest=https://evil.example/&next=//evil.example');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(product.url);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(await events()).toEqual([
      { id: expect.any(String), product_id: product.id, position: 2, session_id: SID, chat_id: null, source: 'chat', sponsored: false, slots: {} }
    ]);
  });

  it("appends the route's click parameter with the event id", async () => {
    await q(`UPDATE purchase_route SET terms = '{"click_param":"wfk_click"}' WHERE id = $1`, [product.route_id]);
    const res = await out(product.id);
    const [e] = await events();
    const dest = new URL(res.headers.get('location') ?? '');
    expect(dest.searchParams.get('wfk_click')).toBe(e?.id);
    expect(`${dest.origin}${dest.pathname}`).toBe(`${new URL(product.url).origin}${new URL(product.url).pathname}`);
  });

  it('ignores a click parameter that is not a plain name', () => {
    expect(destinationOf('https://brand.example/p?x=1', { click_param: 'a&b=c' }, 'e1')).toBe('https://brand.example/p?x=1');
    expect(destinationOf('https://brand.example/p?x=1', { click_param: 'ref' }, 'e1')).toBe('https://brand.example/p?x=1&ref=e1');
    expect(destinationOf('https://brand.example/p', null, 'e1')).toBe('https://brand.example/p');
  });

  it('shows "Link not available" (404, no event) for an unknown, malformed, hidden or route-less product', async () => {
    const hidden = (await q<{ id: string }>(`SELECT id FROM product WHERE status <> 'published' LIMIT 1`))[0]?.id ?? '';
    await q(`UPDATE purchase_route SET status = 'inactive' WHERE id = $1`, [product.route_id]);
    try {
      for (const id of ['00000000-0000-4000-8000-00000000abcd', 'not-a-uuid', hidden, product.id]) {
        const res = await out(id);
        expect(res.status).toBe(404);
        expect(res.headers.get('location')).toBeNull();
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.text()).toContain('Link not available');
      }
    } finally {
      await q(`UPDATE purchase_route SET status = 'active' WHERE id = $1`, [product.route_id]);
    }
    expect(await events()).toEqual([]);
  });

  it('keeps the chat only if it is the caller’s own, and the session only if it exists', async () => {
    await out(product.id, `?c=${CHAT}`);
    await out(product.id, `?c=${OTHER_CHAT}`, { when: at(20) });
    await out(product.id, `?c=${CHAT}`, { sid: 'sessionZZZZZZZZZZZZZZZ', when: at(40) });
    await out(product.id, `?c=${CHAT}`, { sid: null, when: at(60) });
    expect((await events()).map((e) => [e.session_id, e.chat_id])).toEqual([
      [SID, CHAT],
      [SID, null],
      [null, null],
      [null, null]
    ]);
  });

  it('stores coded slots only, {} when invalid, and nothing for a wishlist click', async () => {
    const slots = { age: '3-5', interests: ['dinosaurs'] };
    await out(product.id, `?c=${CHAT}&s=${b64(slots)}`);
    await out(product.id, `?c=${CHAT}&s=${b64({ age: '3-5', note: 'my daughter Aisha' })}`, { when: at(20) });
    await out(product.id, `?c=${CHAT}&src=wishlist&s=${b64(slots)}`, { when: at(40) });
    expect((await events()).map((e) => [e.source, e.chat_id, e.slots])).toEqual([
      ['chat', CHAT, slots],
      ['chat', CHAT, {}],
      ['wishlist', null, {}]
    ]);
    expect(slotsFromParam('%%%')).toEqual({});
    expect(slotsFromParam(b64('x'.repeat(3000)))).toEqual({});
  });

  it('accepts positions 1 to 12 only', async () => {
    for (const [i, pos] of ['1', '12', '0', '13', '2.5', 'x'].entries()) await out(product.id, `?pos=${pos}`, { when: at(i * 20) });
    expect((await events()).map((e) => e.position)).toEqual([1, 12, null, null, null, null]);
  });

  it('marks a click sponsored only when the card says so and the sponsorship is current (hard constraint 5)', async () => {
    await out(product.id, '?sp=1');
    await q(`UPDATE product SET sponsored_until = '2026-11-30' WHERE id = $1`, [product.id]);
    await out(product.id, '?sp=1', { when: at(20) });
    await q(`UPDATE product SET sponsored_until = '2026-12-01' WHERE id = $1`, [product.id]);
    await out(product.id, '?sp=1', { when: at(40) });
    await out(product.id, '', { when: at(60) });
    expect((await events()).map((e) => e.sponsored)).toEqual([false, false, true, false]);
  });

  it('logs the route template only: no product id, no query', async () => {
    const capture = captureLogs();
    try {
      await out(product.id, `?c=${CHAT}&s=${b64({ age: '3-5' })}`);
    } finally {
      capture.restore();
    }
    expect(capture.lines).toEqual([{ level: 'info', ctx: 'out', event: 'request', fields: expect.objectContaining({ method: 'GET', status: 302 }) }]);
    expect(JSON.stringify(capture.lines)).not.toContain(product.id);
  });
});

describe('metrics views', () => {
  it('count a double click (same session, product, within 10 s) once, keeping every row', async () => {
    await out(product.id, `?c=${CHAT}`);
    await out(product.id, `?c=${CHAT}`, { when: at(5) });
    await out(product.id, `?c=${CHAT}`, { when: at(16) });
    await out(product.id, '', { sid: null, when: at(17) });
    await out(product.id, '', { sid: null, when: at(18) });
    expect(await events()).toHaveLength(5);
    expect(await q('SELECT clicks FROM metrics_product WHERE product_id = $1', [product.id])).toEqual([{ clicks: '4' }]);
    const [day] = await q<{ chat_clicks: string; clicks_without_session: string }>(
      `SELECT chats_with_click, clicks_per_chat, clicks_without_session FROM metrics_daily WHERE day = '2026-12-01'`
    );
    // Two chats that day, two counted chat clicks (the one 5 s after the first is a double click).
    expect(day).toEqual({ chats_with_click: '1', clicks_per_chat: '1.0000', clicks_without_session: '2' });
  });

  it('give the same three numbers as the demo’s chatMetrics for the same data', async () => {
    const products = await q<{ id: string; brand_id: string }>(
      `SELECT p.id, p.brand_id FROM product_visible_at($1) p JOIN purchase_route r ON r.product_id = p.id AND r.status = 'active' ORDER BY p.id LIMIT 3`,
      [T0.toISOString()]
    );
    const chats = Array.from({ length: 6 }, (_, i) => ({ id: `c_metrics${String(i).padStart(15, '0')}`, turns: i === 5 ? 0 : i + 1 }));
    const clicks = [
      [0, 0],
      [0, 1],
      [1, 0],
      [3, 2],
      [3, 2]
    ] as const;
    const sales = [
      [0, 49_900],
      [2, 129_900]
    ] as const;
    await q('BEGIN');
    try {
      for (const c of chats) await q(`INSERT INTO chat (id, session_id, turn_count, started_at) VALUES ($1, $2, $3, $4)`, [c.id, SID, c.turns, T0]);
      for (const [i, [chat, p]] of clicks.entries()) {
        runtime.clock = fixedClock(at(100 + i * 30));
        await q(
          `INSERT INTO redirect_event (at, product_id, purchase_route_id, session_id, chat_id, source, slots)
           SELECT $1, $2, r.id, $3, $4, 'chat', '{}' FROM purchase_route r WHERE r.product_id = $2 AND r.status = 'active'`,
          [at(100 + i * 30), products[p]?.id, SID, chats[chat]?.id]
        );
      }
      for (const [i, [p, paise]] of sales.entries()) {
        await q(`INSERT INTO brand_sales_report (brand_id, product_id, order_ref, sold_on, amount_paise) VALUES ($1, $2, $3, '2026-12-01', $4)`, [
          products[p]?.brand_id,
          products[p]?.id,
          `ORD-${i}`,
          paise
        ]);
      }
      const demo = chatMetrics({
        chatSessions: chats.map((c) => ({ id: c.id, startedAt: T0.toISOString(), turns: c.turns })),
        events: clicks.map(([chat, p]) => ({ chatId: chats[chat]?.id, productId: products[p]?.id ?? '' })),
        sales: sales.map(([p, paise]) => ({ productId: products[p]?.id ?? '', amountRs: paise / 100 }))
      } as unknown as Data);
      const [row] = await q<Record<string, string>>(
        `SELECT chats, chats_with_click, click_share, clicks_per_chat, sales, sales_paise FROM metrics_daily WHERE day = '2026-12-01'`
      );
      // The other chats in this database (two fixtures) are counted too: add them to the demo's side.
      const base = 2;
      expect(Number(row?.chats)).toBe(demo.chats + base);
      expect(Number(row?.chats_with_click)).toBe(demo.chatsWithClick);
      expect(Number(row?.click_share)).toBeCloseTo(demo.chatsWithClick / (demo.chats + base), 4);
      expect(Number(row?.clicks_per_chat)).toBeCloseTo((demo.clicksPerChat * demo.chats) / (demo.chats + base), 4);
      expect(Number(row?.sales)).toBe(demo.sales);
      expect(Number(row?.sales_paise)).toBe(demo.salesRs * 100);
      const perProduct = await q<{ product_id: string; clicks: string; sales: string }>(
        'SELECT product_id, clicks, sales FROM metrics_product WHERE product_id = ANY($1) ORDER BY product_id',
        [products.map((p) => p.id)]
      );
      for (const r of perProduct) {
        expect(Number(r.clicks)).toBe(demo.perProduct[r.product_id]?.clicks ?? 0);
        expect(Number(r.sales)).toBe(demo.perProduct[r.product_id]?.sales ?? 0);
      }
    } finally {
      await q('ROLLBACK');
    }
  });
});

describe('turn counters', () => {
  const turn = async (event: unknown) => {
    runtime.clock = fixedClock(T0);
    const res = await postTurn(
      new Request('http://localhost/api/chat/turn', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `wfk_sid=${SID}; wfk_dev=deviceAAAAAAAAAAAAAAAAA` },
        body: JSON.stringify({ chatId: CHAT, slots: {}, shown: [], event })
      }),
      undefined
    );
    expect(res.status).toBe(200);
  };
  const counters = async () =>
    (await q(`SELECT turns_rules, turns_model, turns_zero_slot, turns_no_match, model_failures FROM metrics_daily_rollup WHERE day = '2026-12-01'`))[0] ?? {};

  it('count rules turns, empty parses and searches with no match; pills count nothing', async () => {
    await q('DELETE FROM metrics_daily_rollup');
    await turn({ kind: 'text', text: 'building toys for a 4 year old' });
    await turn({ kind: 'text', text: 'hello there' });
    await turn({ kind: 'act', act: { t: 'age', band: '6-8' } });
    expect(await counters()).toMatchObject({ turns_rules: 2, turns_model: 0, turns_zero_slot: 1, model_failures: 0 });
  });
});
