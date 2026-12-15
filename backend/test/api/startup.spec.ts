// Plan 4.7 layer 3: the backend refuses to start against another environment's database, a database without
// deployment_env, or a production database holding synthetic rows. Step 7 of the guard test also runs the real
// entry point (scripts/check-startup.ts) and checks its exit code.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot } from '@/src/startup';
import { captureLogs } from '@/src/log';
import { createTestDb, withOwner, type TestDb } from '../helpers/test-db';

const KEYS = { IP_HASH_KEY: 'i'.repeat(40), DEVICE_HASH_KEY: 'd'.repeat(40), PUBLIC_ORIGIN: 'https://wfk.example.in' };
const sourceFor = (db: TestDb, env: string) => ({ WFK_ENV: env, DATABASE_URL: db.url, ...KEYS });

const bootResult = async (db: TestDb, env: string) => {
  const result = await boot('wfk-test', sourceFor(db, env));
  if (result.ok) await result.runtime.close();
  return result;
};

const runEntry = (db: TestDb, env: string, extra: Record<string, string> = {}) =>
  spawnSync('npx', ['tsx', 'scripts/check-startup.ts'], {
    cwd: join(import.meta.dirname, '..', '..'),
    env: { ...process.env, ...sourceFor(db, env), ...extra },
    encoding: 'utf8'
  });

let staging: TestDb;
let production: TestDb;
let unset: TestDb;
beforeAll(async () => {
  [staging, production, unset] = await Promise.all([createTestDb({ env: 'staging' }), createTestDb({ env: 'production' }), createTestDb()]);
});
afterAll(async () => {
  await Promise.all([staging.drop(), production.drop(), unset.drop()]);
});

describe('startup check', () => {
  it('starts when WFK_ENV matches the database', async () => {
    expect(await bootResult(staging, 'staging')).toMatchObject({ ok: true });
    expect(await bootResult(production, 'production')).toMatchObject({ ok: true });
  });

  it('refuses WFK_ENV=production against a staging database, and the other way round', async () => {
    expect(await bootResult(staging, 'production')).toEqual({ ok: false, reason: 'WFK_ENV=production but the database is staging' });
    expect(await bootResult(production, 'staging')).toEqual({ ok: false, reason: 'WFK_ENV=staging but the database is production' });
  });

  it('refuses a database without deployment_env', async () => {
    expect(await bootResult(unset, 'dev')).toMatchObject({ ok: false, reason: expect.stringContaining('no deployment_env') });
  });

  it('logs the sponsored switch on every start: false on a new production database (Q4)', async () => {
    const capture = captureLogs();
    const result = await boot('wfk-test', sourceFor(production, 'production'));
    capture.restore();
    if (result.ok) await result.runtime.close();
    const ready = capture.lines.find((l) => l.ctx === 'startup' && l.event === 'ready');
    expect(ready?.fields.sponsoredOn).toBe(false);
  });

  it('refuses an invalid config before touching the database', async () => {
    const capture = captureLogs();
    const result = await boot('wfk-test', { WFK_ENV: 'production', DATABASE_URL: production.url, PUBLIC_ORIGIN: KEYS.PUBLIC_ORIGIN });
    capture.restore();
    expect(result).toEqual({ ok: false, reason: 'invalid configuration' });
    expect(capture.lines[0]?.fields.settings).toBe('IP_HASH_KEY,DEVICE_HASH_KEY');
    expect(JSON.stringify(capture.lines)).not.toContain(production.url);
  });

  it('refuses a production database holding synthetic rows that got past a disabled trigger', async () => {
    const c = production.client;
    const brandId = (await c.query<{ id: string }>(`INSERT INTO brand (name, url, platform) VALUES ('Real', 'https://real-brand.in', 'shopify') RETURNING id`))
      .rows[0]?.id;
    // Simulates a bypass of the guard. Disabling a trigger needs table ownership, which the app role lacks (0022).
    await withOwner(production, async (o) => {
      await o.query('ALTER TABLE product DISABLE TRIGGER product_no_synthetic');
      await o.query(
        `INSERT INTO product (brand_id, source_url, name, price_paise, price_as_of, legacy_ref) VALUES ($1, 'https://real-brand.in/p/1', 'P', 100, '2099-06-01', 'syn-001')`,
        [brandId]
      );
      await o.query('ALTER TABLE product ENABLE TRIGGER product_no_synthetic');
    });
    try {
      expect(await bootResult(production, 'production')).toEqual({
        ok: false,
        reason: 'synthetic data in a production database (0 brands, 1 products)'
      });
      // Plan 4.7 step 7: the real entry point exits 1.
      const entry = runEntry(production, 'production');
      expect(entry.status).toBe(1);
      expect(entry.stderr).toContain('synthetic data in a production database');
    } finally {
      await c.query(`DELETE FROM product WHERE legacy_ref = 'syn-001'`);
    }
    expect(runEntry(production, 'production').status).toBe(0);
  });

  it('refuses a production database holding a brand on a reserved test host', async () => {
    const c = production.client;
    await withOwner(production, async (o) => {
      await o.query('ALTER TABLE brand DISABLE TRIGGER brand_no_synthetic');
      await o.query(`INSERT INTO brand (name, url, platform) VALUES ('Leak', 'https://alder-test.example', 'shopify')`);
      await o.query('ALTER TABLE brand ENABLE TRIGGER brand_no_synthetic');
    });
    try {
      expect(await bootResult(production, 'production')).toMatchObject({ ok: false, reason: expect.stringContaining('(1 brands, 0 products)') });
    } finally {
      await c.query(`DELETE FROM brand WHERE url = 'https://alder-test.example'`);
    }
  });

  it('exits 1 from the entry point against another environment', () => {
    const entry = runEntry(staging, 'production');
    expect(entry.status).toBe(1);
    expect(entry.stderr).toContain('WFK_ENV=production but the database is staging');
  });
});

describe('the dev-only sign-in switch at startup (plan 2.7)', () => {
  it.each(['staging', 'production'])('refuses WFK_DEV_SIGNIN=1 with WFK_ENV=%s, logging the setting name only', async (env) => {
    const db = env === 'staging' ? staging : production;
    const capture = captureLogs();
    const result = await boot('wfk-test', { ...sourceFor(db, env), WFK_DEV_SIGNIN: '1' });
    capture.restore();
    expect(result).toEqual({ ok: false, reason: 'invalid configuration' });
    expect(capture.lines[0]?.fields.settings).toBe('WFK_DEV_SIGNIN');
    expect(JSON.stringify(capture.lines)).not.toContain(db.url);
  });

  it('the real entry point exits 1 for staging with WFK_DEV_SIGNIN=1, and 0 without it', () => {
    const refused = runEntry(staging, 'staging', { WFK_DEV_SIGNIN: '1' });
    expect(refused.status).toBe(1);
    expect(refused.stdout + refused.stderr).toContain('WFK_DEV_SIGNIN');
    expect(runEntry(staging, 'staging').status).toBe(0);
  });

  it('refuses staging without PUBLIC_ORIGIN (the Origin check needs it)', async () => {
    const { PUBLIC_ORIGIN: _origin, ...withoutOrigin } = sourceFor(staging, 'staging');
    const capture = captureLogs();
    const result = await boot('wfk-test', withoutOrigin);
    capture.restore();
    expect(result).toEqual({ ok: false, reason: 'invalid configuration' });
    expect(capture.lines[0]?.fields.settings).toBe('PUBLIC_ORIGIN');
  });
});
