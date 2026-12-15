// POST /api/chat/turn (plan 6.2, 11.5): happy paths, every cap, the model and its failures, spend, and the
// response allowlist. Runs the real route handler in-process over the demo catalogue loaded at T0.

import type { ModelEvent } from '@wfk/core/chat';
import { makeSeed } from '@wfk/core/demo-data/seed';
import type { Slots } from '@wfk/core/types';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/chat/turn/route';
import { loadConfig } from '@/src/config';
import { loadDemoData } from '@/src/demo-data/load';
import { captureLogs } from '@/src/log';
import { createRateLimiter } from '@/src/rate-limit';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { handleTurn } from '@/src/turn/handle';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = new Date('2026-12-01T06:30:00.000Z');
const DAY = '2026-12-01';
const CANARY = 'ZQX-canary-7731 my daughter Aisha';
const MODEL_TEXT = 'kuch dikhao'; // the rules find no slot, so the model is asked

let testDb: TestDb;
let runtime: Runtime;
const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;

type Body = { chatId: string | null; slots: Slots; shown: string[]; event: unknown };
type Reply = {
  chatId: string;
  slots: Slots;
  shown: string[];
  reply: { text: string; cards: { id: string; name: string; brandName: string; price: number; photoUrl: string | null; reason: string | null; tag: string | null }[]; pills: { label: string; act: { t: string } }[] } | null;
  caps: { typedLeft: number; guestDayLeft: number | null };
};

/** A browser: keeps its cookies and the chat state between turns, as the client app will. */
const browser = (ip = '203.0.113.10') => {
  let cookie = '';
  let state: Omit<Body, 'event'> = { chatId: null, slots: {}, shown: [] };
  const send = async (event: unknown, override: Partial<Body> = {}) => {
    const res = await handleTurn(
      new Request('http://localhost/api/chat/turn', {
        method: 'POST',
        headers: { cookie, 'cf-connecting-ip': ip, 'content-type': 'application/json' },
        body: JSON.stringify({ ...state, event, ...override })
      }),
      runtime,
      T0
    );
    const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
    if (set.length) cookie = set.join('; ');
    const text = await res.text();
    const body = res.ok ? (JSON.parse(text) as Reply) : undefined;
    if (body) state = { chatId: body.chatId, slots: body.slots, shown: body.shown };
    return { res, text, body };
  };
  return { send, say: (text: string) => send({ kind: 'text', text }), tap: (act: unknown) => send({ kind: 'act', act }), newChat: () => (state = { chatId: null, slots: {}, shown: [] }) };
};

const modelStub = (answer: (message: string) => ModelEvent) => {
  const calls: { message: string; slots: Slots }[] = [];
  return {
    calls,
    model: {
      parse: async (message: string, slots: Slots) => {
        calls.push({ message, slots });
        return answer(message);
      }
    }
  };
};

const resetCounters = async () => {
  await q('DELETE FROM llm_usage');
  await q('DELETE FROM spend_alert');
  await q('DELETE FROM guest_device_day');
  await q(
    `UPDATE ops_setting SET guest_chat_cap = 5, guest_daily_cap = 15, llm_disabled = false, llm_daily_cap_paise = 2500, llm_monthly_paise = 50000`
  );
};

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  const config = loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url, IP_HASH_KEY: 'i'.repeat(40), DEVICE_HASH_KEY: 'd'.repeat(40) });
  runtime = createRuntime(config, 'wfk-test');
  await loadDemoData(runtime.db, makeSeed(T0, { synthetic: true }));
});
afterAll(async () => {
  await runtime.close();
  await testDb.drop();
});
beforeEach(async () => {
  await resetCounters();
  runtime.model = null;
  runtime.ipLimiter = createRateLimiter();
  runtime.ops = { get: async () => (await import('@/src/stores/ops-settings')).readOpsSettings(runtime.db) };
});

describe('happy paths', () => {
  it('a pill tap: cards with names, photos and approved reason lines; both cookies; no-store', async () => {
    const b = browser();
    const { res, body } = await b.tap({ t: 'multi', acts: [{ t: 'age', band: '3-5' }, { t: 'cat', cat: 'building' }] });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.getSetCookie().map((c) => c.split('=')[0]).sort()).toEqual(['wfk_dev', 'wfk_sid']);
    expect(body?.slots).toEqual({ age: '3-5', category: 'building' });
    const cards = body?.reply?.cards ?? [];
    expect(cards).toHaveLength(3);
    const approved = new Set((await q<{ text: string }>('SELECT text FROM reason_line WHERE approved_at IS NOT NULL')).map((r) => r.text));
    for (const c of cards) {
      expect(c.photoUrl).toMatch(/^\/img\/[0-9a-f-]{36}$/);
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.reason === null || approved.has(c.reason)).toBe(true);
    }
    // One tap, however many pills it applies (core counts turns, as the demo's pill-tap cap does).
    expect(await q('SELECT tap_count, typed_count FROM chat WHERE id = $1', [body?.chatId])).toEqual([{ tap_count: 1, typed_count: 0 }]);
    expect((await q<{ n: number }>('SELECT sum(shown)::int AS n FROM product_impression_day WHERE day = $1', [DAY]))[0]?.n).toBeGreaterThanOrEqual(3);
  });

  it('typed text read by the rules: counted on the chat and the device, not charged', async () => {
    const b = browser();
    const { body } = await b.say('building toys for a 4 year old');
    expect(body?.slots).toMatchObject({ age: '3-5', category: 'building' });
    expect(body?.reply?.cards).toHaveLength(3);
    expect(body?.caps).toEqual({ typedLeft: 4, guestDayLeft: 14 });
    expect(await q('SELECT typed_count FROM chat WHERE id = $1', [body?.chatId])).toEqual([{ typed_count: 1 }]);
    expect(await q('SELECT count(*)::int AS n FROM llm_usage')).toEqual([{ n: 0 }]);
  });

  it('text plus picked pills in one turn', async () => {
    const b = browser();
    const { body } = await b.send({ kind: 'text', text: 'something for a 4 year old', acts: [{ t: 'budget', cap: 1000 }] });
    expect(body?.slots).toMatchObject({ age: '3-5', budget: 1000 });
    expect(await q('SELECT typed_count, tap_count FROM chat WHERE id = $1', [body?.chatId])).toEqual([{ typed_count: 1, tap_count: 1 }]);
  });

  it('no match at the budget: steps the budget up one cap', async () => {
    const { body } = await browser().say('puzzles for a 1 year old under 500');
    expect(body?.slots.budget).toBe(1000);
    expect(body?.reply?.text).toMatch(/^Nothing under/);
    expect(body?.reply?.cards.length).toBeGreaterThan(0);
  });

  it('nothing at all: relax pills, not a dead end', async () => {
    const { body } = await browser().say('soft toys for a 13 year old');
    expect(body?.reply?.cards).toHaveLength(0);
    expect(body?.reply?.pills.some((p) => p.act.t === 'relax' || p.act.t === 'age')).toBe(true);
  });

  it('a repeated search in one chat demotes what was already shown', async () => {
    const b = browser();
    const first = (await b.say('something for a 4 year old')).body?.reply?.cards.map((c) => c.id) ?? [];
    const second = (await b.say('something for a 4 year old')).body?.reply?.cards.map((c) => c.id) ?? [];
    expect(first.length).toBeGreaterThan(0);
    expect(second).not.toEqual(first);
  });

  it('ignores shown ids that are not visible products', async () => {
    const { body } = await browser().send({ kind: 'act', act: { t: 'age', band: '6-8' } }, { shown: ['not-a-product', '00000000-0000-4000-8000-000000000000'] });
    expect(body?.shown.every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
    expect(body?.shown).not.toContain('not-a-product');
  });
});

describe('caps', () => {
  it('the guest chat cap: the 6th typed message gets the cap reply, is not counted and calls no model', async () => {
    const stub = modelStub(() => ({ failed: 'should not be called' }));
    runtime.model = stub.model;
    const b = browser();
    for (let i = 0; i < 5; i++) await b.say('something for a 4 year old');
    const { body } = await b.say(MODEL_TEXT);
    expect(body?.reply?.text).toContain('5-message limit');
    expect(body?.caps.typedLeft).toBe(0);
    expect(await q('SELECT typed_count FROM chat WHERE id = $1', [body?.chatId])).toEqual([{ typed_count: 5 }]);
    expect(stub.calls).toHaveLength(0);
  });

  it('a client cannot reset the count by sending another chat id: it gets a new chat, the device count carries on', async () => {
    await q('UPDATE ops_setting SET guest_daily_cap = 3');
    const b = browser();
    for (let i = 0; i < 3; i++) {
      b.newChat();
      await b.say('something for a 4 year old');
    }
    b.newChat();
    const { body } = await b.say('something for a 6 year old');
    expect(body?.reply?.text).toContain("today's limit of 3 typed messages");
    expect(body?.caps.guestDayLeft).toBe(0);
    expect(await q('SELECT typed_count FROM guest_device_day')).toEqual([{ typed_count: 3 }]);
    // Pills still work after the device cap.
    expect((await b.tap({ t: 'age', band: '6-8' })).body?.reply?.cards.length).toBeGreaterThan(0);
  });

  it('the per-IP limit answers 429 with Retry-After and echoes nothing', async () => {
    runtime.ipLimiter = createRateLimiter({ limit: 2 });
    const b = browser('198.51.100.1');
    await b.say('something for a 4 year old');
    await b.say('something for a 4 year old');
    const { res, text } = await b.say(CANARY);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(JSON.parse(text).error.code).toBe('rate_limited');
    expect(text).not.toContain('ZQX');
    // Pill taps are not limited per IP.
    expect((await b.tap({ t: 'age', band: '3-5' })).res.status).toBe(200);
  });
});

describe('bad requests', () => {
  const raw = async (body: string) =>
    handleTurn(new Request('http://localhost/api/chat/turn', { method: 'POST', body, headers: { 'cf-connecting-ip': '192.0.2.1' } }), runtime, T0);
  const base = { chatId: null, slots: {}, shown: [], event: { kind: 'act', act: { t: 'reset' } } };

  it.each([
    ['invalid JSON', '{"chatId":'],
    ['an unknown top-level key', JSON.stringify({ ...base, note: CANARY })],
    ['free text in a slot', JSON.stringify({ ...base, slots: { category: CANARY } })],
    ['a text act', JSON.stringify({ ...base, event: { kind: 'act', act: { t: 'text', text: CANARY } } })],
    ['a profile act (child profiles are off)', JSON.stringify({ ...base, event: { kind: 'act', act: { t: 'profile', id: CANARY } } })],
    ['text over 2,000 bytes', JSON.stringify({ ...base, event: { kind: 'text', text: `${CANARY} ${'x'.repeat(2000)}` } })],
    ['more than 100 shown ids', JSON.stringify({ ...base, shown: Array.from({ length: 101 }, (_, i) => `id-${i}`) })],
    ['an extra field on the event', JSON.stringify({ ...base, event: { kind: 'text', text: 'hi', note: CANARY } })]
  ])('refuses %s with a fixed 400 that echoes nothing', async (_label, body) => {
    const res = await raw(body);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: { code: 'bad_request', message: 'The request was not valid.', retryAfterS: null } });
    expect(text).not.toContain('ZQX');
  });

  it('writes nothing for a refused body', async () => {
    const before = await q('SELECT count(*)::int AS n FROM session');
    await raw(JSON.stringify({ ...base, slots: { category: CANARY } }));
    expect(await q('SELECT count(*)::int AS n FROM session')).toEqual(before);
  });
});

describe('the model', () => {
  it('is asked only what the rules cannot read, with the message and slots only; its answer is validated and charged', async () => {
    const stub = modelStub(() => ({ raw: { intent: 'search', age: '3-5', interests: ['dinosaurs'] }, tokensIn: 1000, tokensOut: 100 }));
    runtime.model = stub.model;
    const b = browser();
    await b.say('building toys for a 4 year old');
    expect(stub.calls).toHaveLength(0);
    const { body } = await b.say(MODEL_TEXT);
    expect(stub.calls).toEqual([{ message: MODEL_TEXT, slots: expect.objectContaining({ age: '3-5', category: 'building' }) }]);
    expect(body?.slots.interests).toContain('dinosaurs');
    // (1000 × 0.1 + 100 × 0.5) / 1e6 USD × 95 = ₹0.01425 → 1 paisa.
    expect(await q('SELECT calls, tokens_in::int, tokens_out::int, cost_paise::int FROM llm_usage WHERE day = $1', [DAY])).toEqual([
      { calls: 1, tokens_in: 1000, tokens_out: 100, cost_paise: 1 }
    ]);
  });

  it('never lets model text reach the parent (hard constraint 2)', async () => {
    runtime.model = modelStub(() => ({
      raw: { intent: 'search', age: '3-5', category: CANARY, interests: [CANARY], reply: CANARY, note: CANARY },
      tokensIn: 10,
      tokensOut: 10
    })).model;
    const { text } = await browser().say(MODEL_TEXT);
    expect(text).not.toContain('ZQX');
    expect(text).not.toContain('Aisha');
  });

  it.each(['timeout', 'provider_error_500', 'bad_answer'])('falls back to the rules on %s and charges nothing', async (reason) => {
    runtime.model = modelStub(() => ({ failed: reason })).model;
    const { res, body } = await browser().say(MODEL_TEXT);
    expect(res.status).toBe(200);
    expect(body?.reply?.text.length).toBeGreaterThan(0);
    expect(await q('SELECT count(*)::int AS n FROM llm_usage')).toEqual([{ n: 0 }]);
  });

  it('is not called when today’s spend has reached the cap, or the worst case would cross it', async () => {
    const stub = modelStub(() => ({ raw: { intent: 'search' }, tokensIn: 1, tokensOut: 1 }));
    runtime.model = stub.model;
    await q(`INSERT INTO llm_usage (day, calls, cost_paise) VALUES ($1, 1, 2500)`, [DAY]);
    expect((await browser().say(MODEL_TEXT)).res.status).toBe(200);
    await q(`UPDATE llm_usage SET cost_paise = 2499 WHERE day = $1`, [DAY]); // worst case (≈4 paise) would cross 2500
    expect((await browser().say(MODEL_TEXT)).res.status).toBe(200);
    expect(stub.calls).toHaveLength(0);
  });

  it('raises spend alerts and turns itself off at 100%', async () => {
    await q('UPDATE ops_setting SET llm_daily_cap_paise = 10');
    // (1000 × 0.1 + 1000 × 0.5) / 1e6 USD × 95 = ₹0.057 → 6 paise; the worst case of one call is about 3 paise.
    const stub = modelStub(() => ({ raw: { intent: 'search', age: '3-5' }, tokensIn: 1_000, tokensOut: 1_000 }));
    runtime.model = stub.model;
    await browser().say(MODEL_TEXT);
    expect(await q(`SELECT scope, pct FROM spend_alert ORDER BY pct`)).toEqual([
      { scope: 'day', pct: 50 }
    ]);
    await q(`UPDATE llm_usage SET cost_paise = 4 WHERE day = $1`, [DAY]); // room for one more worst case
    await browser().say(MODEL_TEXT);
    expect((await q<{ pct: number }>(`SELECT pct FROM spend_alert WHERE scope = 'day' ORDER BY pct`)).map((r) => r.pct)).toEqual([50, 80, 100]);
    expect(await q('SELECT llm_disabled FROM ops_setting')).toEqual([{ llm_disabled: true }]);
    await browser().say(MODEL_TEXT);
    expect(stub.calls).toHaveLength(2);
  });

  it('is never called when switched off in config', async () => {
    runtime.model = null;
    const { body } = await browser().say(MODEL_TEXT);
    expect(body?.reply).not.toBeNull();
  });
});

describe('response allowlist and logs', () => {
  it('never returns turn internals or the parent’s text, and logs nothing of it', async () => {
    setRuntime(runtime);
    const capture = captureLogs();
    const res = await POST(
      new Request('http://localhost/api/chat/turn', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '192.0.2.9' },
        body: JSON.stringify({ chatId: null, slots: {}, shown: [], event: { kind: 'text', text: `${CANARY} building toys for a 4 year old` } })
      }),
      undefined
    );
    capture.restore();
    setRuntime(undefined);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['caps', 'chatId', 'reply', 'shown', 'slots']);
    expect(Object.keys(JSON.parse(text).reply).sort()).toEqual(['cards', 'groups', 'hint', 'pills', 'text']);
    for (const s of [text, JSON.stringify(capture.lines)]) {
      expect(s).not.toContain('ZQX');
      expect(s).not.toContain('Aisha');
    }
    expect(text).not.toMatch(/"(info|input|parse|notes|llm|msgs)"/);
  });
});
