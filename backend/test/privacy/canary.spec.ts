// The privacy canary (plan 11.4, hard constraints 1 and 8). A parent's words, carrying a canary and a child's name,
// go through every path that receives text: rules turns, model turns, capped turns, invalid bodies, a handler that
// throws with the text in its error, cookies, headers, and click-outs with the canary in their query. Then the canary
// must be in no database row (every table, every schema), no log line, nothing written to stdout or stderr, and no
// response. There is no error-report service in M1; the logger is the only transport, and it is captured here.
//
// The Caddy access log is checked by its configuration (test/security/http.spec.ts); a live Caddy run joins this test
// when the Compose variant can run in CI.

import { fixedClock } from '@wfk/core/clock';
import { makeSeed } from '@wfk/core/demo-data/seed';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postTurn } from '@/app/api/chat/turn/route';
import { GET as getOut } from '@/app/out/[id]/route';
import { loadConfig } from '@/src/config';
import { exportProductsCsv } from '@/src/csv/products';
import { loadDemoData } from '@/src/demo-data/load';
import { drainPurgeOutbox } from '@/src/jobs/cdn-purge';
import { runImport } from '@/src/jobs/import-run';
import { queueImport } from '@/src/jobs/queue-import';
import { purgeOldRows } from '@/src/jobs/retention';
import { sweepCatalogue } from '@/src/jobs/sweep';
import { captureLogs } from '@/src/log';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { readOpsSettings } from '@/src/stores/ops-settings';
import type { ObjectStore } from '@/src/storage';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = new Date('2026-12-01T06:30:00.000Z');
const CANARY = 'ZQX-canary-7731 my daughter Aisha';
/** "my daughter" is read by the rules, which then never need the model; these turns carry the token (no digits: a number reads as a budget) and the name. */
const MODEL_CANARY = 'ZQX-canary Aisha';
const NEEDLES = [/ZQX/i, /canary-7731/i, /aisha/i];
let testDb: TestDb;
let runtime: Runtime;
const responses: string[] = [];
const modelMessages: string[] = [];
const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;

/** Every row of every user table, as text, in every schema (ours and pg-boss's). The equivalent of pg_dump --data-only. */
const databaseText = async () => {
  const tables = await q<{ s: string; t: string }>(
    `SELECT table_schema AS s, table_name AS t FROM information_schema.tables
     WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`
  );
  const out: string[] = [];
  for (const { s, t } of tables) {
    const rows = await q<{ r: string }>(`SELECT x::text AS r FROM "${s}"."${t}" x`);
    out.push(...rows.map((r) => `${s}.${t}: ${r.r}`));
  }
  return out;
};
const hits = (texts: readonly string[]) => texts.filter((t) => NEEDLES.some((n) => n.test(t)));

const turn = async (body: unknown, headers: Record<string, string> = {}) => {
  const res = await postTurn(
    new Request('http://localhost/api/chat/turn', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.77', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    }),
    undefined
  );
  const text = await res.text();
  responses.push(`${res.status} ${[...res.headers].map(([k, v]) => `${k}:${v}`).join(' ')} ${text}`);
  return { res, text };
};

const memory = new Map<string, Uint8Array<ArrayBuffer>>();
const store: ObjectStore = {
  get: async (k) => {
    const b = memory.get(k);
    return b ? { body: new Response(b).body ?? new ReadableStream(), contentLength: b.length } : null;
  },
  put: async (k, b) => void memory.set(k, b)
};

let logLines: unknown[] = [];
const written: string[] = [];

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url, DB_STATEMENT_TIMEOUT_MS: '30000' }), 'wfk-test');
  runtime.clock = fixedClock(T0);
  runtime.objects = store;
  // Settings are changed during the run, so read them fresh each turn (the 10 s cache would hide the changes).
  runtime.ops = { get: () => readOpsSettings(runtime.db) };
  await loadDemoData(runtime.db, makeSeed(T0, { synthetic: true }));
  setRuntime(runtime);
  expect(hits(await databaseText())).toEqual([]);

  // Capture everything: the logger's sink, every console method and raw writes to stdout and stderr.
  const capture = captureLogs();
  const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void written.push(args.map(String).join(' ')))
  );
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => (written.push(String(chunk)), true));
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => (written.push(String(chunk)), true));
  try {
    // Seven typed turns come before the cap loop below, which then reaches the chat cap.
    await q(`UPDATE ops_setting SET guest_chat_cap = 8, guest_daily_cap = 10`);
    const browser = { cookie: '', chatId: null as string | null };
    const say = async (text: string) => {
      const { res, text: body } = await turn({ chatId: browser.chatId, slots: {}, shown: [], event: { kind: 'text', text } }, { cookie: browser.cookie });
      const set = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      if (set) browser.cookie = set;
      if (res.ok) browser.chatId = (JSON.parse(body) as { chatId: string }).chatId;
    };

    // Rules turns, the canary at the start, middle and end.
    await say(`${CANARY} wants building toys, she is 4`);
    await say(`building toys for ${CANARY}, age 4`);
    await say(`toys for a 4 year old: ${CANARY}`);
    // One spaceless word: the logger's safe-string rule would let it through, so only this suite can catch code that
    // logs the text under an innocent key.
    await say('ZQX-canary-7731');
    // Model turns: a stub that answers slots only.
    runtime.model = {
      parse: async (message) => {
        modelMessages.push(message);
        return { raw: { intent: 'search', age: '3-5' }, tokensIn: 900, tokensOut: 40 };
      }
    };
    await q(`UPDATE ops_setting SET llm_disabled = false`);
    await say(`kuch dikhao ${MODEL_CANARY}`);
    await say(`${MODEL_CANARY} kuch accha sa`);
    // A model failure, and a model that throws with the text in its error (the route answers 500).
    runtime.model = { parse: async () => ({ failed: 'timeout' }) };
    await say(`kuch bhi ${MODEL_CANARY}`);
    runtime.model = {
      parse: async (message) => {
        throw new Error(`provider choked on: ${message}`);
      }
    };
    await say(`kuch nahi ${MODEL_CANARY}`);
    runtime.model = null;
    // Over the chat cap and the device's daily cap.
    for (let i = 0; i < 6; i++) await say(`${CANARY} again ${i}`);
    // Invalid bodies, the canary in the wrong places.
    await turn({ chatId: null, slots: { age: CANARY }, shown: [], event: { kind: 'text', text: CANARY } });
    await turn({ chatId: CANARY, slots: {}, shown: [CANARY], event: { kind: 'text', text: 'hi' } });
    await turn({ chatId: null, slots: {}, shown: [], event: { kind: 'act', act: { t: 'text', text: CANARY } } });
    await turn({ chatId: null, slots: {}, shown: [], event: { kind: 'text', text: CANARY }, note: CANARY });
    await turn(`{"broken json ${CANARY}`);
    // The canary in cookies and headers.
    await turn(
      { chatId: null, slots: {}, shown: [], event: { kind: 'text', text: 'toys for a 5 year old' } },
      { cookie: `wfk_sid=${encodeURIComponent(CANARY)}; wfk_dev=${encodeURIComponent(CANARY)}`, 'user-agent': CANARY, referer: `https://x.example/?q=${CANARY}` }
    );

    // Click-outs with the canary in s=, an unknown parameter and the chat id.
    const p = (await q<{ id: string }>(`SELECT p.id FROM product_visible_at($1) p JOIN purchase_route r ON r.product_id = p.id AND r.status = 'active' LIMIT 1`, [T0.toISOString()]))[0];
    const s = Buffer.from(JSON.stringify({ age: '3-5', note: CANARY })).toString('base64url');
    for (const query of [`?s=${s}`, `?pos=1&x=${encodeURIComponent(CANARY)}`, `?c=${encodeURIComponent(CANARY)}&s=${encodeURIComponent(CANARY)}`]) {
      const res = await getOut(new Request(`http://localhost/out/${p?.id}${query}`, { headers: { cookie: browser.cookie, 'user-agent': CANARY } }), {
        params: Promise.resolve({ id: p?.id ?? '' })
      });
      responses.push(`${res.status} ${[...res.headers].map(([k, v]) => `${k}:${v}`).join(' ')} ${await res.text()}`);
    }

    // The worker's jobs over the same data.
    await sweepCatalogue(runtime.db, T0);
    await drainPurgeOutbox(runtime.db, null);
    await purgeOldRows(runtime.db, T0);
    const queued = await queueImport({ db: runtime.db, objects: store, send: async () => 'job', kind: 'products', bytes: new TextEncoder().encode(await exportProductsCsv(runtime.db)), by: 'ops@client.in' });
    if (queued.ok) await runImport(runtime.db, store, queued.runId, T0);
  } finally {
    capture.restore();
    for (const spy of [...consoleSpies, out, err]) spy.mockRestore();
    logLines = capture.lines;
  }
}, 120_000);

afterAll(async () => {
  setRuntime(undefined);
  await runtime.close();
  await testDb.drop();
});

describe('the canary', () => {
  it('reached the server: the model was asked with it, and the turns were answered', async () => {
    const statuses = responses.map((r) => r.slice(0, 3)).join(',');
    expect(modelMessages.some((m) => m.includes('ZQX')), `model asked ${modelMessages.length} times`).toBe(true);
    expect(responses.length, statuses).toBeGreaterThanOrEqual(20);
    expect(responses.some((r) => r.startsWith('500')), `a 500 among ${statuses}`).toBe(true);
    expect(responses.some((r) => r.startsWith('400')), `a 400 among ${statuses}`).toBe(true);
    const left = responses.map((r) => /"typedLeft":(\d+),"guestDayLeft":(\d+)/.exec(r)?.slice(1).join('/') ?? '-').join(' ');
    expect(responses.some((r) => r.includes('"typedLeft":0') || r.includes('"guestDayLeft":0')), `a cap reached: ${left}`).toBe(true);
  });

  it('is in no database row, in any table or schema', async () => {
    expect(hits(await databaseText())).toEqual([]);
  });

  it('is in no log line and nothing written to stdout or stderr', () => {
    expect(logLines.length).toBeGreaterThan(20);
    expect(hits(logLines.map((l) => JSON.stringify(l)))).toEqual([]);
    expect(hits(written)).toEqual([]);
  });

  it('is in no response: body, header or cookie', () => {
    expect(hits(responses)).toEqual([]);
  });
});
