// Security checks (plan 11.6): /out takes no destination from the client and answers 405 to other methods; CSV cells
// that a spreadsheet would run are neutralised on export and restored on import; Caddy sets the security headers and
// logs nothing personal; no model key in a client bundle.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeSeed } from '@wfk/core/demo-data/seed';
import { parseCsv } from '@wfk/core/csv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as outRoute from '@/app/out/[id]/route';
import { loadConfig } from '@/src/config';
import { exportProductsCsv, importProductsCsv } from '@/src/csv/products';
import { loadDemoData } from '@/src/demo-data/load';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { createTestDb, type TestDb } from '../helpers/test-db';

const T0 = new Date('2026-12-01T06:30:00.000Z');
const REPO = join(import.meta.dirname, '..', '..', '..');
let testDb: TestDb;
let runtime: Runtime;
const q = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await testDb.client.query<T>(text, params)).rows;

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url }), 'wfk-test');
  runtime.clock = { now: () => T0 };
  await loadDemoData(runtime.db, makeSeed(T0, { synthetic: true }));
  setRuntime(runtime);
});
afterAll(async () => {
  setRuntime(undefined);
  await runtime.close();
  await testDb.drop();
});

describe('/out', () => {
  const visible = async () =>
    (await q<{ id: string; url: string }>(
      `SELECT p.id, r.url FROM product_visible_at($1) p JOIN purchase_route r ON r.product_id = p.id AND r.status = 'active' ORDER BY p.id LIMIT 1`,
      [T0.toISOString()]
    ))[0] ?? { id: '', url: '' };

  it('redirects only to the stored route, whatever destination-like parameters arrive (hard constraint 6)', async () => {
    const p = await visible();
    for (const evil of ['url=https://evil.example', 'redirect=//evil.example', 'next=javascript:alert(1)', 'u=%2F%2Fevil.example', 'dest=https:%2F%2Fevil.example']) {
      const res = await outRoute.GET(new Request(`http://localhost/out/${p.id}?${evil}`), { params: Promise.resolve({ id: p.id }) });
      expect(res.headers.get('location')).toBe(p.url);
    }
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)('answers 405 to %s and records nothing', async (method) => {
    const p = await visible();
    const before = (await q<{ n: number }>('SELECT count(*)::int AS n FROM redirect_event'))[0]?.n;
    const res = await outRoute[method](new Request(`http://localhost/out/${p.id}`, { method }), { params: Promise.resolve({ id: p.id }) });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET');
    expect((await q<{ n: number }>('SELECT count(*)::int AS n FROM redirect_event'))[0]?.n).toBe(before);
  });
});

describe('CSV formula injection', () => {
  it('exports each dangerous first character with one apostrophe, and a round trip restores the text exactly', async () => {
    const ids = (await q<{ id: string }>('SELECT id FROM product ORDER BY id LIMIT 6')).map((r) => r.id);
    const values = ['=HYPERLINK("http://evil.example")', '+1+1', '-2+3', '@SUM(A1)', '\tTAB', '\rCR'];
    for (const [i, id] of ids.entries()) await q('UPDATE product SET short_description = $2 WHERE id = $1', [id, values[i]]);
    const text = await exportProductsCsv(runtime.db);
    const col = parseCsv(text)[0]?.indexOf('short_description') ?? -1;
    const cells = new Map(parseCsv(text).map((r) => [r[0], r[col] ?? '']));
    for (const [i, id] of ids.entries()) {
      const cell = cells.get(id) ?? '';
      expect(cell.startsWith("'"), `${JSON.stringify(values[i])} exported as ${JSON.stringify(cell)}`).toBe(true);
    }
    expect(await importProductsCsv(runtime.db, text, T0)).toMatchObject({ ok: true });
    const back = await q<{ id: string; short_description: string }>('SELECT id, short_description FROM product WHERE id = ANY($1)', [ids]);
    for (const [i, id] of ids.entries()) expect(back.find((b) => b.id === id)?.short_description).toBe(values[i]);
  });
});

describe('Caddy', () => {
  const caddyfile = readFileSync(join(REPO, 'docker', 'Caddyfile'), 'utf8');
  it('sets HSTS, nosniff and a CSP, and accepts Cloudflare only', () => {
    expect(caddyfile).toMatch(/Strict-Transport-Security "max-age=31536000/);
    expect(caddyfile).toMatch(/X-Content-Type-Options "nosniff"/);
    expect(caddyfile).toMatch(/Content-Security-Policy "default-src 'none'; frame-ancestors 'none'"/);
    expect(caddyfile).toMatch(/import cloudflare_only/);
    expect(readFileSync(join(REPO, 'docker', 'cloudflare-ips.caddy'), 'utf8')).toMatch(/not remote_ip 173\.245\.48\.0\/20 .*2400:cb00::\/32/);
  });
  it('logs no query string, client address or headers (hard constraint 1)', () => {
    for (const rule of [
      /request>uri regexp \\\?\.\*\$ ""/,
      /request>headers delete/,
      /request>remote_ip delete/,
      /request>client_ip delete/,
      /resp_headers delete/
    ]) {
      expect(caddyfile).toMatch(rule);
    }
  });
});

describe('client bundles', () => {
  const files = (dir: string): string[] =>
    existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)])) : [];
  it.each(['backend', join('apps', 'demo')])('%s/.next/static holds no model key (when built)', (app) => {
    for (const f of files(join(REPO, app, '.next', 'static'))) expect(readFileSync(f, 'utf8')).not.toContain('sk-ant');
  });
});
