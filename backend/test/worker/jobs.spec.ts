// T17: the worker jobs (cdn.purge, catalogue.sweep, retention.purge, csv.import, sales.import) over the demo
// catalogue at T0, with a fake CDN and an in-memory object store; and one run through a real pg-boss instance.

import { fixedClock } from '@wfk/core/clock';
import { parseCsv, PRODUCT_EXPORT_HEADER, toCsv } from '@wfk/core/csv';
import { makeSeed } from '@wfk/core/demo-data/seed';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CdnPurger } from '@/src/cdn';
import { loadConfig } from '@/src/config';
import { exportProductsCsv } from '@/src/csv/products';
import { loadDemoData } from '@/src/demo-data/load';
import { drainPurgeOutbox } from '@/src/jobs/cdn-purge';
import { runImport } from '@/src/jobs/import-run';
import { queueImport } from '@/src/jobs/queue-import';
import { purgeOldRows } from '@/src/jobs/retention';
import { sweepCatalogue } from '@/src/jobs/sweep';
import { captureLogs } from '@/src/log';
import { createRuntime, type Runtime } from '@/src/runtime';
import type { ObjectStore } from '@/src/storage';
import { setUpWorker } from '@/worker/setup';
import { resultLine } from '@/scripts/import-cli';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = new Date('2026-12-01T06:30:00.000Z');
const ORIGIN = 'https://wfk.test';
let testDb: TestDb;
let runtime: Runtime;
const files = new Map<string, Uint8Array<ArrayBuffer>>();
const memoryStore: ObjectStore = {
  get: async (key) => {
    const bytes = files.get(key);
    return bytes ? { body: new Response(bytes).body ?? new ReadableStream(), contentLength: bytes.length } : null;
  },
  put: async (key, body) => void files.set(key, body)
};
const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;
const fakeCdn = (fail = false) => {
  const calls: string[][] = [];
  const purger: CdnPurger = {
    purge: async (urls) => {
      if (fail) throw new Error('cloudflare purge answered 500');
      calls.push([...urls]);
    }
  };
  return { calls, cdn: { purger, origin: ORIGIN } };
};
const outboxCount = async () => Number((await q<{ n: string }>('SELECT count(*) AS n FROM cdn_purge_outbox'))[0]?.n);
const published = (limit: number) =>
  q<{ id: string; photo_asset_id: string }>(`SELECT id, photo_asset_id FROM product WHERE status = 'published' ORDER BY id LIMIT $1`, [limit]);

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url, DB_STATEMENT_TIMEOUT_MS: '30000' }), 'wfk-test');
  runtime.clock = fixedClock(T0);
  runtime.objects = memoryStore;
  await loadDemoData(runtime.db, makeSeed(T0, { synthetic: true }));
});
afterAll(async () => {
  await runtime.close();
  await testDb.drop();
});

describe('cdn.purge', () => {
  it('purges the page and photo of each changed product, 30 URLs a call, then clears the rows', async () => {
    await q('DELETE FROM cdn_purge_outbox');
    const ps = await published(20);
    await q(`UPDATE product SET price_paise = price_paise + 100 WHERE id = ANY($1)`, [ps.map((p) => p.id)]);
    expect(await outboxCount()).toBeGreaterThanOrEqual(20);
    const { calls, cdn } = fakeCdn();
    const result = await drainPurgeOutbox(runtime.db, cdn);
    expect(calls.every((c) => c.length <= 30)).toBe(true);
    const urls = calls.flat();
    expect(new Set(urls).size).toBe(urls.length);
    for (const p of ps) expect(urls).toEqual(expect.arrayContaining([`${ORIGIN}/api/products/${p.id}`, `${ORIGIN}/img/${p.photo_asset_id}`]));
    expect(result.urls).toBe(urls.length);
    expect(await outboxCount()).toBe(0);
  });

  it('leaves every row in place when the CDN call fails, for pg-boss to retry', async () => {
    const [p] = await published(1);
    await q(`UPDATE product SET price_paise = price_paise + 100 WHERE id = $1`, [p?.id]);
    const before = await outboxCount();
    await expect(drainPurgeOutbox(runtime.db, fakeCdn(true).cdn)).rejects.toThrow('cloudflare purge answered 500');
    expect(await outboxCount()).toBe(before);
    expect(await drainPurgeOutbox(runtime.db, null)).toMatchObject({ rows: before, urls: 0 });
    expect(await outboxCount()).toBe(0);
  });
});

describe('csv.import and sales.import', () => {
  const queue = async (kind: 'products' | 'sales', text: string) => {
    const sent: unknown[] = [];
    const r = await queueImport({ db: runtime.db, objects: memoryStore, send: async (n, d) => (sent.push([n, d]), 'job-1'), kind, bytes: new TextEncoder().encode(text), by: 'curator@client.in' });
    if (!r.ok) throw new Error(r.reason);
    return { runId: r.runId, sent };
  };

  it('queues the run id only, keeps the file privately, and records who asked', async () => {
    const { runId, sent } = await queue('products', await exportProductsCsv(runtime.db));
    expect(sent).toEqual([['csv.import', { runId }]]);
    expect(files.has(`imports/${runId}.csv`)).toBe(true);
    expect(await q('SELECT kind, status, created_by FROM import_run WHERE id = $1', [runId])).toEqual([{ kind: 'products', status: 'queued', created_by: null }]);
    expect(await q(`SELECT action, after FROM audit_log WHERE entity_id = $1`, [runId])).toEqual([
      { action: 'import.queued', after: { kind: 'products', by: 'curator@client.in' } }
    ]);
  });

  it('refuses a file over 2 MB before storing anything', async () => {
    const n = files.size;
    const r = await queueImport({ db: runtime.db, objects: memoryStore, send: async () => null, kind: 'products', bytes: new Uint8Array(2 * 1024 * 1024 + 1), by: 'curator@client.in' });
    expect(r).toEqual({ ok: false, reason: 'file_too_large' });
    expect(files.size).toBe(n);
  });

  it('applies a good file and records rows_ok and the created / updated / unchanged counts (M2-T02)', async () => {
    const { runId } = await queue('products', await exportProductsCsv(runtime.db));
    expect(await runImport(runtime.db, memoryStore, runId, T0)).toMatchObject({ status: 'done' });
    const [run] = await q<{ status: string; rows_ok: number; rows_created: number; rows_updated: number; rows_unchanged: number; errors: unknown[] }>(
      'SELECT status, rows_ok, rows_created, rows_updated, rows_unchanged, errors FROM import_run WHERE id = $1',
      [runId]
    );
    expect(run).toMatchObject({ status: 'done', errors: [], rows_created: 0, rows_updated: 0 });
    expect(run?.rows_ok).toBeGreaterThan(100);
    expect(run?.rows_unchanged).toBe(run?.rows_ok);
  });

  it('stores warnings (line, column, code, fixed message; never a value) and still applies the file', async () => {
    const [p] = await q<{ id: string }>('SELECT id FROM product ORDER BY id LIMIT 1');
    const text = await exportProductsCsv(runtime.db);
    const col = PRODUCT_EXPORT_HEADER.indexOf('interests');
    const edited = `${toCsv(parseCsv(text).filter((r) => r.length > 1).map((r) => (r[0] === p?.id ? r.map((c, i) => (i === col ? 'art|space|music|animals' : c)) : r)))}\n`;
    const { runId } = await queue('products', edited);
    expect(await runImport(runtime.db, memoryStore, runId, T0)).toMatchObject({ status: 'done' });
    const [run] = await q<{ rows_updated: number; warnings: { line: number; column: string; code: string; message: string }[] }>(
      'SELECT rows_updated, warnings FROM import_run WHERE id = $1',
      [runId]
    );
    expect(run?.rows_updated).toBe(1);
    expect(run?.warnings).toContainEqual({ line: expect.any(Number), column: 'interests', code: 'many_interests', message: expect.any(String) });
    expect(JSON.stringify(run?.warnings)).not.toContain('animals');
  });

  it('a sales import counts its inserted rows as created', async () => {
    const [p] = await q<{ id: string; brand_id: string }>('SELECT id, brand_id FROM product ORDER BY id LIMIT 1');
    const { runId } = await queue('sales', `date,brand_id,product_id,order_ref,amount_inr\n2026-11-30,${p?.brand_id},${p?.id},T02-ORDER-1,499\n`);
    expect(await runImport(runtime.db, memoryStore, runId, T0)).toMatchObject({ status: 'done' });
    expect(await q('SELECT rows_ok, rows_created, rows_updated, rows_unchanged, warnings FROM import_run WHERE id = $1', [runId])).toEqual([
      { rows_ok: 1, rows_created: 1, rows_updated: 0, rows_unchanged: 0, warnings: [] }
    ]);
  });

  it('the CLI prints what the import did (finding M2F2)', () => {
    expect(resultLine('products', { rows_created: 1, rows_updated: 2, rows_unchanged: 225 })).toBe('created 1, updated 2, unchanged 225');
    expect(resultLine('sales', { rows_created: 4, rows_updated: 0, rows_unchanged: 0 })).toBe('inserted 4');
  });

  it('records every error of a bad file, with no cell values, and writes nothing', async () => {
    const [p] = await q<{ id: string; brand_id: string }>('SELECT id, brand_id FROM product ORDER BY id LIMIT 1');
    const text = `date,brand_id,product_id,order_ref,amount_inr\n2026-11-30,${p?.brand_id},${p?.id},ZQX-canary-1,0\n`;
    const { runId } = await queue('sales', text);
    const capture = captureLogs();
    try {
      expect(await runImport(runtime.db, memoryStore, runId, T0)).toMatchObject({ status: 'failed' });
    } finally {
      capture.restore();
    }
    const [run] = await q<{ status: string; errors: unknown[] }>('SELECT status, errors FROM import_run WHERE id = $1', [runId]);
    expect(run?.errors).toEqual([{ line: 2, column: 'amount_inr', code: 'bad_amount', message: expect.any(String) }]);
    expect(JSON.stringify([run, capture.lines])).not.toContain('ZQX');
    expect(await q(`SELECT count(*)::int AS n FROM brand_sales_report WHERE order_ref = 'ZQX-canary-1'`)).toEqual([{ n: 0 }]);
  });

  it('fails a run whose file is missing or not UTF-8', async () => {
    const missing = await queue('products', 'x');
    files.delete(`imports/${missing.runId}.csv`);
    expect(await runImport(runtime.db, memoryStore, missing.runId, T0)).toMatchObject({ status: 'failed', errors: [{ code: 'file_missing' }] });
    const binary = await queue('products', 'x');
    files.set(`imports/${binary.runId}.csv`, new Uint8Array([0xff, 0xfe, 0x00]));
    expect(await runImport(runtime.db, memoryStore, binary.runId, T0)).toMatchObject({ status: 'failed', errors: [{ code: 'not_utf8' }] });
  });
});

describe('retention.purge', () => {
  const OLD = new Date('2026-10-20T06:30:00.000Z'); // 42 days before T0
  it('keeps the numbers of old days, then deletes sessions, chats and device days older than 30 days', async () => {
    const [p] = await q<{ id: string; route: string }>(
      `SELECT p.id, r.id AS route FROM product p JOIN purchase_route r ON r.product_id = p.id AND r.status = 'active' ORDER BY p.id LIMIT 1`
    );
    await q(`INSERT INTO session (id, started_at) VALUES ('old-session', $1), ('new-session', $2)`, [OLD, T0]);
    await q(`INSERT INTO chat (id, session_id, started_at, turn_count) VALUES ('old-chat-1', 'old-session', $1, 3), ('old-chat-2', 'old-session', $1, 1), ('new-chat', 'new-session', $2, 2)`, [OLD, T0]);
    await q(`INSERT INTO guest_device_day (device_hash, day) VALUES ('d', '2026-10-20'), ('d', '2026-12-01')`);
    await q(
      `INSERT INTO redirect_event (at, product_id, purchase_route_id, session_id, chat_id, source, slots)
       VALUES ($1, $2, $3, 'old-session', 'old-chat-1', 'chat', '{}'), ($4, $2, $3, 'old-session', 'old-chat-1', 'chat', '{}')`,
      [OLD, p?.id, p?.route, new Date(OLD.getTime() + 60_000)]
    );
    const result = await purgeOldRows(runtime.db, T0);
    expect(result).toEqual({ sessions: 1, chats: 2, deviceDays: 1 });
    expect(await q(`SELECT day::text, chats, chats_with_click, chat_clicks FROM metrics_daily_rollup WHERE day = '2026-10-20'`)).toEqual([
      { day: '2026-10-20', chats: 2, chats_with_click: 1, chat_clicks: 2 }
    ]);
    expect(await q(`SELECT id FROM chat WHERE id IN ('old-chat-1', 'old-chat-2', 'new-chat')`)).toEqual([{ id: 'new-chat' }]);
    expect(await q(`SELECT count(*)::int AS n FROM redirect_event WHERE at < '2026-10-21'`)).toEqual([{ n: 2 }]);
    // Running again (the rows are gone now) keeps the numbers.
    await purgeOldRows(runtime.db, T0);
    expect(await q(`SELECT chats, chat_clicks FROM metrics_daily_rollup WHERE day = '2026-10-20'`)).toEqual([{ chats: 2, chat_clicks: 2 }]);
  });
});

describe('the worker with pg-boss', () => {
  it('runs a queued catalogue import to the end', async () => {
    const boss = new PgBoss({ connectionString: testDb.url, application_name: 'wfk-test-boss', max: 2, migrate: false });
    await boss.start();
    try {
      await setUpWorker(boss, runtime, { cdn: null });
      const r = await queueImport({
        db: runtime.db,
        objects: memoryStore,
        send: (n, d) => boss.send(n, d),
        kind: 'products',
        bytes: new TextEncoder().encode(await exportProductsCsv(runtime.db)),
        by: 'curator@client.in'
      });
      if (!r.ok) throw new Error(r.reason);
      let status = 'queued';
      for (let i = 0; i < 60 && (status === 'queued' || status === 'running'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        status = (await q<{ status: string }>('SELECT status FROM import_run WHERE id = $1', [r.runId]))[0]?.status ?? '';
      }
      expect(status).toBe('done');
      expect((await q<{ name: string }>(`SELECT name FROM pgboss.schedule ORDER BY name`)).map((s) => s.name)).toEqual([
        'catalogue.sweep',
        'cdn.purge',
        'retention.purge'
      ]);
    } finally {
      await boss.stop({ graceful: false, close: true });
    }
  }, 30_000);
});

describe('catalogue.sweep', () => {
  it('suspends every published product that is no longer visible, with its reason, and alerts above 10%', async () => {
    const victims = await published(30);
    await q(`UPDATE purchase_route SET status = 'inactive' WHERE product_id = ANY($1)`, [victims.map((p) => p.id)]);
    const capture = captureLogs();
    let result;
    try {
      result = await sweepCatalogue(runtime.db, T0);
    } finally {
      capture.restore();
    }
    expect(result.suspended).toBeGreaterThanOrEqual(30);
    expect(result.alert).toBe(result.suspended / result.published > 0.1);
    // Each gets the first reason that applies; a product with only its route removed gets the route reason.
    const after = await q<{ status: string; suspended_reason: string }>(`SELECT status, suspended_reason FROM product WHERE id = ANY($1)`, [victims.map((p) => p.id)]);
    expect(after.every((r) => r.status === 'suspended' && r.suspended_reason.length > 0)).toBe(true);
    expect(after.map((r) => r.suspended_reason)).toContain('No active purchase route');
    expect(await q(`SELECT count(*)::int AS n FROM product_visible_at($1) p WHERE p.status = 'published'`, [T0.toISOString()])).toEqual([
      { n: result.published - result.suspended }
    ]);
    if (result.alert) expect(capture.lines.map((l) => l.event)).toContain('sweep_alert');
    // A second run finds nothing more.
    expect((await sweepCatalogue(runtime.db, T0)).suspended).toBe(0);
  });
});
