// The db module (T07): runtime values have the shapes the generated types promise, and session settings apply.

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/client';
import { createTestDb, type TestDb } from '../helpers/test-db';

let testDb: TestDb;
let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  ({ db, close } = createDb({ databaseUrl: testDb.url, maxConnections: 2, statementTimeoutMs: 1_234, applicationName: 'wfk-test' }));
});
afterAll(async () => {
  await close();
  await testDb.drop();
});

describe('createDb', () => {
  it('parses values the way src/db/types.ts declares them', async () => {
    const { rows } = await sql<{ d: unknown; ts: unknown; big: unknown; num: unknown; iv: unknown; en: unknown }>`
      SELECT '2099-06-01'::date AS d, '2099-06-01T06:30:00Z'::timestamptz AS ts, 9007199254740993::int8 AS big,
             95.50::numeric(8,2) AS num, '1 day'::interval AS iv, 'published'::product_status AS en`.execute(db);
    expect(rows[0]).toEqual({
      d: '2099-06-01',
      ts: new Date('2099-06-01T06:30:00Z'),
      big: '9007199254740993',
      num: '95.50',
      iv: '1 day',
      en: 'published'
    });
  });

  it('applies the session settings', async () => {
    const { rows } = await sql<{ tz: string; st: string; app: string }>`
      SELECT current_setting('TimeZone') AS tz, current_setting('statement_timeout') AS st,
             current_setting('application_name') AS app`.execute(db);
    expect(rows[0]).toEqual({ tz: 'UTC', st: '1234ms', app: 'wfk-test' });
  });

  it('runs typed queries against tables and views', async () => {
    const bands = await db.selectFrom('age_band').select(['slug', 'min_months']).orderBy('sort').execute();
    expect(bands[0]).toEqual({ slug: '0-2', min_months: 0 });
    const settings = await db.selectFrom('ops_setting').select(['usd_inr_rate', 'sponsored_on']).executeTakeFirstOrThrow();
    expect(settings).toEqual({ usd_inr_rate: '95.00', sponsored_on: false });
    const visible = await db.selectFrom('product_visible').select('id').execute();
    expect(visible).toEqual([]);
  });
});
