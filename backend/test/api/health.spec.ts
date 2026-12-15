// GET /api/health (plan 6.8) and the route wrapper every route uses (plan 6.1): request id, staging header, one
// access-log line without the query string, and a plain 500 that echoes nothing when a handler throws.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/health/route';
import { loadConfig } from '@/src/config';
import { errorResponse, route } from '@/src/http';
import { captureLogs } from '@/src/log';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { createTestDb, type TestDb } from '../helpers/test-db';

const CANARY = 'ZQX-canary-7731 my daughter Aisha';
const KEYS = { IP_HASH_KEY: 'i'.repeat(40), DEVICE_HASH_KEY: 'd'.repeat(40), PUBLIC_ORIGIN: 'https://wfk.example.in' };

let testDb: TestDb;
let runtime: Runtime | undefined;
const useRuntime = async (env: string, databaseUrl: string) => {
  await runtime?.close();
  runtime = createRuntime(loadConfig({ WFK_ENV: env, DATABASE_URL: databaseUrl, APP_VERSION: 'v1.2.3', ...KEYS }));
  setRuntime(runtime);
};
const get = (path: string) => GET(new Request(`http://localhost${path}`), undefined);

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
});
afterAll(async () => {
  await runtime?.close();
  setRuntime(undefined);
  await testDb.drop();
});

describe('GET /api/health', () => {
  it('answers ok with the version, uncached, with a request id', async () => {
    await useRuntime('ci', testDb.url);
    const res = await get('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: 'up', version: 'v1.2.3' });
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-wfk-env')).toBeNull();
  });

  it('marks every staging response', async () => {
    await useRuntime('staging', testDb.url);
    expect((await get('/api/health')).headers.get('x-wfk-env')).toBe('staging');
  });

  it('answers 503 when the database is down, without its address in the body or the log', async () => {
    await useRuntime('ci', 'postgres://wfk:pw-not-logged@127.0.0.1:1/none');
    const capture = captureLogs();
    const res = await get('/api/health');
    capture.restore();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, db: 'down', version: 'v1.2.3' });
    expect(JSON.stringify(capture.lines)).not.toContain('pw-not-logged');
  });
});

describe('route wrapper', () => {
  it('logs one line per request with the route template only: no path ids, no query string', async () => {
    await useRuntime('ci', testDb.url);
    const capture = captureLogs();
    await get(`/api/health?s=${encodeURIComponent(CANARY)}`);
    capture.restore();
    const access = capture.lines.filter((l) => l.event === 'request');
    expect(access).toHaveLength(1);
    expect(access[0]).toMatchObject({ ctx: 'api/health', fields: { method: 'GET', status: 200 } });
    expect(access[0]?.fields).not.toHaveProperty('path');
    expect(JSON.stringify(capture.lines)).not.toContain('ZQX-canary-7731');
  });

  it('turns a thrown error into a plain 500 that echoes nothing', async () => {
    const failing = route('api/test', async () => {
      throw new Error(`could not handle ${CANARY}`);
    });
    const capture = captureLogs();
    const res = await failing(new Request('http://localhost/api/test', { method: 'POST', body: CANARY }), undefined);
    capture.restore();
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ error: { code: 'internal', message: 'Something went wrong.', retryAfterS: null } });
    expect(body + JSON.stringify(capture.lines)).not.toContain('ZQX-canary-7731');
    expect(capture.lines.map((l) => l.event)).toEqual(['unhandled', 'request']);
  });

  it('sets Retry-After for rate limits', async () => {
    const res = errorResponse('rate_limited', { retryAfterS: 30 });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
    expect(((await res.json()) as { error: unknown }).error).toEqual({ code: 'rate_limited', message: 'Too many requests. Please try again shortly.', retryAfterS: 30 });
  });
});
