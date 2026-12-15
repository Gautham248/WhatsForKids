// T12: CapStore, SpendStore, EventSink and ops settings over Postgres (plan 6.2 steps 4-6 and 10, 6.4).

import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '@/src/db/client';
import { ensureSession } from '@/src/session';
import { pgCapStore } from '@/src/stores/cap-store';
import { pgEventSink } from '@/src/stores/event-sink';
import { cachedOpsSettings, readOpsSettings } from '@/src/stores/ops-settings';
import { pgSpendStore } from '@/src/stores/spend-store';
import { seedProduct } from '../helpers/fixtures';
import { createTestDb, type TestDb } from '../helpers/test-db';

const DAY = '2099-06-01';
let testDb: TestDb;
let db: Db;
let close: () => Promise<void>;
const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;
const session = async (id: string) => {
  await ensureSession(db, { sessionId: id, deviceHash: `dev-${id}`, ipHash: `ip-${id}` });
  return id;
};

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  ({ db, close } = createDb({ databaseUrl: testDb.url, maxConnections: 8 }));
});
afterAll(async () => {
  await close();
  await testDb.drop();
});

describe('CapStore', () => {
  const caps = () => pgCapStore(db);

  it('starts a chat with a server-issued id and zero counts', async () => {
    const sid = await session('s-new-chat-000000000000');
    const opened = await caps().openChat(sid, null);
    expect(opened).toMatchObject({ typed: 0, taps: 0 });
    expect(opened.chatId).toMatch(/^c_[A-Za-z0-9_-]{22}$/);
    expect(await q('SELECT session_id FROM chat WHERE id = $1', [opened.chatId])).toEqual([{ session_id: sid }]);
  });

  it('counts typed turns and taps on the chat and the session, from the database only', async () => {
    const sid = await session('s-counting-000000000000');
    const { chatId } = await caps().openChat(sid, null);
    await caps().countTurn(chatId, 'typed', 0);
    await caps().countTurn(chatId, 'typed', 0);
    await caps().countTurn(chatId, 'tap', 3);
    await caps().countTurn(chatId, 'tap', -5); // never decreases
    expect(await caps().openChat(sid, chatId)).toEqual({ chatId, typed: 2, taps: 3 });
    expect(await q('SELECT turn_count FROM chat WHERE id = $1', [chatId])).toEqual([{ turn_count: 4 }]);
    expect(await q('SELECT turn_count FROM session WHERE id = $1', [sid])).toEqual([{ turn_count: 4 }]);
  });

  it.each([
    ['an unknown chat id', () => 'c_AAAAAAAAAAAAAAAAAAAAAA'],
    ['a malformed chat id', () => 'my daughter Aisha'],
    ['another session’s chat id', () => 'OTHER']
  ])('starts a new chat for %s, never adopting the client’s id', async (_label, chosen) => {
    const sid = await session('s-reset-try-00000000000');
    const other = await caps().openChat(await session('s-other-sess-00000000000'), null);
    await caps().countTurn(other.chatId, 'typed', 0);
    const clientId = chosen() === 'OTHER' ? other.chatId : chosen();
    const opened = await caps().openChat(sid, clientId);
    expect(opened.chatId).not.toBe(clientId);
    expect(opened).toMatchObject({ typed: 0, taps: 0 });
    expect(await q('SELECT count(*)::int AS n FROM chat WHERE id = $1', [clientId === other.chatId ? 'none' : clientId])).toEqual([{ n: 0 }]);
  });

  it('counts guest typed messages per device and IST day, safely under concurrency', async () => {
    await Promise.all(Array.from({ length: 12 }, () => caps().countGuestTyped('device-a', DAY)));
    await caps().countGuestTyped('device-a', '2099-06-02');
    expect(await caps().guestTypedToday('device-a', DAY)).toBe(12);
    expect(await caps().guestTypedToday('device-a', '2099-06-02')).toBe(1);
    expect(await caps().guestTypedToday('device-b', DAY)).toBe(0);
  });
});

describe('SpendStore', () => {
  const spend = () => pgSpendStore(db);
  beforeEach(async () => {
    await q('DELETE FROM llm_usage');
    await q('DELETE FROM spend_alert');
    await q('UPDATE ops_setting SET llm_disabled = false, llm_daily_cap_paise = 1000, llm_monthly_paise = 4000');
  });

  it('reports usage against both caps', async () => {
    expect(await spend().state(DAY)).toEqual({ dayPaise: 0, monthPaise: 0, dayCapPaise: 1000, monthCapPaise: 4000, disabled: false });
    await spend().add('2099-05-31', 10, 10, 300); // last month: not in June's total
    await spend().add('2099-06-02', 10, 10, 200);
    await spend().add(DAY, 100, 20, 150);
    await spend().add(DAY, 100, 20, 150);
    expect(await spend().state(DAY)).toMatchObject({ dayPaise: 300, monthPaise: 500 });
    expect(await q('SELECT calls, tokens_in::int, tokens_out::int FROM llm_usage WHERE day = $1', [DAY])).toEqual([
      { calls: 2, tokens_in: 200, tokens_out: 40 }
    ]);
  });

  it('raises each alert once per period, several in one call when a jump crosses them', async () => {
    expect((await spend().add(DAY, 1, 1, 400)).alerts).toEqual([]);
    expect((await spend().add(DAY, 1, 1, 450)).alerts).toEqual([
      { scope: 'day', pct: 50 },
      { scope: 'day', pct: 80 }
    ]);
    expect((await spend().add(DAY, 1, 1, 10)).alerts).toEqual([]);
    expect(await q('SELECT scope, period, pct, spent_paise::int, cap_paise::int FROM spend_alert ORDER BY pct')).toEqual([
      { scope: 'day', period: DAY, pct: 50, spent_paise: 850, cap_paise: 1000 },
      { scope: 'day', period: DAY, pct: 80, spent_paise: 850, cap_paise: 1000 }
    ]);
  });

  it('turns the model off at 100% of the daily cap', async () => {
    const { alerts } = await spend().add(DAY, 1, 1, 1000);
    expect(alerts).toContainEqual({ scope: 'day', pct: 100 });
    expect((await spend().state(DAY)).disabled).toBe(true);
  });

  it('turns the model off at 100% of the monthly budget, counted across days', async () => {
    for (const day of ['2099-06-01', '2099-06-02', '2099-06-03', '2099-06-04']) await spend().add(day, 1, 1, 999);
    const { alerts } = await spend().add('2099-06-05', 1, 1, 4);
    expect(alerts).toEqual([{ scope: 'month', pct: 100 }]);
    expect((await spend().state('2099-06-05')).disabled).toBe(true);
    expect(await q(`SELECT period, pct FROM spend_alert WHERE scope = 'month' ORDER BY pct`)).toEqual([
      { period: '2099-06', pct: 50 },
      { period: '2099-06', pct: 80 },
      { period: '2099-06', pct: 100 }
    ]);
  });

  it('raises an alert exactly once when concurrent calls cross it together', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => spend().add(DAY, 1, 1, 100)));
    const raised = results.flatMap((r) => r.alerts).filter((a) => a.scope === 'day');
    expect(raised.filter((a) => a.pct === 50)).toHaveLength(1);
    expect(raised.filter((a) => a.pct === 80)).toHaveLength(1);
    expect((await spend().state(DAY)).dayPaise).toBe(800);
  });
});

describe('EventSink', () => {
  it('upserts impressions per product and day', async () => {
    const { productId } = await seedProduct(testDb.client);
    const sink = pgEventSink(db);
    await sink.impressions(DAY, [productId, productId]);
    await sink.impressions(DAY, [productId]);
    await sink.impressions(DAY, []);
    expect(await q('SELECT shown FROM product_impression_day WHERE product_id = $1 AND day = $2', [productId, DAY])).toEqual([{ shown: 3 }]);
  });

  it('records a click-out with coded slots and returns its id, and refuses free text in slots', async () => {
    const { productId } = await seedProduct(testDb.client);
    const routeId = (await q<{ id: string }>('SELECT id FROM purchase_route WHERE product_id = $1', [productId]))[0]?.id ?? '';
    const sid = await session('s-click-out-00000000000');
    const { chatId } = await pgCapStore(db).openChat(sid, null);
    const base = { productId, routeId, position: 2, sessionId: sid, chatId, source: 'chat' as const, sponsored: false };
    const id = await pgEventSink(db).redirect({ ...base, slots: { age: '3-5', budget: 1000 } });
    expect(await q('SELECT position, session_id, chat_id, source, sponsored, slots FROM redirect_event WHERE id = $1', [id])).toEqual([
      { position: 2, session_id: sid, chat_id: chatId, source: 'chat', sponsored: false, slots: { age: '3-5', budget: 1000 } }
    ]);
    await expect(pgEventSink(db).redirect({ ...base, slots: { category: 'my daughter Aisha' } })).rejects.toThrow();
  });
});

describe('ops settings', () => {
  it('reads the defaults and caches them for the TTL', async () => {
    await q('UPDATE ops_setting SET guest_chat_cap = 5, llm_disabled = false');
    let t = 0;
    const ops = cachedOpsSettings(db, { ttlMs: 10_000, now: () => t });
    expect(await ops.get()).toMatchObject({ guestChatCap: 5, userChatCap: 10, pillTapCap: 40, guestDailyCap: 15, usdInrRate: 95, llmDisabled: false });
    await q('UPDATE ops_setting SET guest_chat_cap = 7');
    t = 9_999;
    expect((await ops.get()).guestChatCap).toBe(5);
    t = 10_000;
    expect((await ops.get()).guestChatCap).toBe(7);
    expect((await readOpsSettings(db)).guestChatCap).toBe(7);
    await q('UPDATE ops_setting SET guest_chat_cap = 5');
  });
});
