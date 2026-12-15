// Staff auth without Google: the dev-only sign-in (plan 2.7), requireStaff (2.3, 2.4), the audit helper (M2-T03) and
// sign-out (2.2, taken from M2-T04). Google sign-in joins this file in M2-T04.

import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as devGet, POST as devPost } from '@/app/api/auth/dev/route';
import { GET as signOutGet, POST as signOutPost } from '@/app/api/auth/signout/route';
import { writeAudit } from '@/src/audit';
import { requireStaff, type StaffRole } from '@/src/auth/require-staff';
import { STAFF_COOKIE } from '@/src/auth/staff-session';
import { loadConfig, type Config } from '@/src/config';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { createTestDb, type TestDb } from '../helpers/test-db';

const ORIGIN = 'http://localhost:3100';
const KEYS = { IP_HASH_KEY: 'i'.repeat(40), DEVICE_HASH_KEY: 'd'.repeat(40) };
const CTX = { params: Promise.resolve({}) };

let testDb: TestDb;
let runtime: Runtime;
const q = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) => (await testDb.client.query(text, values)).rows as T[];
const count = async (table: string) => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]?.n);

/** Swaps the runtime's config for one test group; the database stays the same. */
const useConfig = (config: Config) => {
  runtime.config = config;
};
const configFor = (source: Record<string, string>) => loadConfig({ DATABASE_URL: testDb.url, ...source });
const devOn = () => configFor({ WFK_ENV: 'ci', WFK_DEV_SIGNIN: '1', PUBLIC_ORIGIN: ORIGIN });

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/api/auth/dev`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
const get = () => new Request(`${ORIGIN}/api/auth/dev`);
const tokenOf = (res: Response) => /__Host-wfk_staff=([A-Za-z0-9_-]+);/.exec(res.headers.get('set-cookie') ?? '')?.[1];

const allow = async (email: string, role: StaffRole) => {
  await q(`INSERT INTO staff_allowlist (email_lower, role) VALUES ($1, $2) ON CONFLICT (email_lower) DO UPDATE SET role = $2`, [email, role]);
};
/** Signs `email` in through the dev route and returns the cookie token. */
const signIn = async (email: string, role: StaffRole) => {
  await allow(email, role);
  const res = await devPost(post({ email }), CTX);
  expect(res.status).toBe(200);
  const token = tokenOf(res);
  if (!token) throw new Error('no staff cookie');
  return token;
};
const adminRequest = (token: string | null, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new Request(`${ORIGIN}/api/admin/anything`, {
    method: init.method ?? 'GET',
    headers: { ...(token ? { cookie: `${STAFF_COOKIE}=${token}` } : {}), ...init.headers },
    ...(init.method && init.method !== 'GET' ? { body: '{}' } : {})
  });
const sessionWhere = (token: string) => [createHash('sha256').update(token).digest()];

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(devOn(), 'wfk-test');
  setRuntime(runtime);
});
afterAll(async () => {
  setRuntime(undefined);
  await runtime.close();
  await testDb.drop();
});
beforeEach(() => useConfig(devOn()));

describe('/api/auth/dev is not served outside dev and ci (plan 2.7)', () => {
  const notFound = { error: { code: 'not_found', message: 'Not found.', retryAfterS: null } };
  const expectNothingServed = async () => {
    await allow('owner@example.com', 'owner');
    const [sessions, audits, users] = [await count('staff_session'), await count('audit_log'), await count('app_user')];
    for (const res of [await devGet(get(), CTX), await devPost(post({ email: 'owner@example.com' }), CTX)]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(notFound);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect([await count('staff_session'), await count('audit_log'), await count('app_user')]).toEqual([sessions, audits, users]);
  };

  it.each(['staging', 'production'])('%s: 404, no cookie, no session row', async (env) => {
    useConfig(configFor({ WFK_ENV: env, PUBLIC_ORIGIN: 'https://wfk.example.in', ...KEYS }));
    await expectNothingServed();
  });

  it.each(['staging', 'production'])('%s with WFK_DEV_SIGNIN=1 is refused at load; a config that slipped through still gets 404', async (env) => {
    expect(() => configFor({ WFK_ENV: env, PUBLIC_ORIGIN: 'https://wfk.example.in', WFK_DEV_SIGNIN: '1', ...KEYS })).toThrow(/WFK_DEV_SIGNIN/);
    useConfig({ ...configFor({ WFK_ENV: env, PUBLIC_ORIGIN: 'https://wfk.example.in', ...KEYS }), devSignIn: true });
    await expectNothingServed();
  });

  it.each(['dev', 'ci'])('%s without WFK_DEV_SIGNIN: 404', async (env) => {
    useConfig(configFor({ WFK_ENV: env, PUBLIC_ORIGIN: ORIGIN }));
    await expectNothingServed();
  });
});

describe('/api/auth/dev in dev and ci with WFK_DEV_SIGNIN=1', () => {
  it('GET is 405 (sign-in is a POST)', async () => {
    const res = await devGet(get(), CTX);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('signs in an allowlisted email: a __Host- cookie, one session row holding only the hash, one audit row', async () => {
    await allow('curator@example.com', 'curator');
    const audits = await count('audit_log');
    const res = await devPost(post({ email: '  Curator@Example.com ' }), CTX);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, role: 'curator' });
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-wfk_staff=[A-Za-z0-9_-]{43}; Max-Age=43200; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    const token = tokenOf(res) ?? '';
    const [row] = await q<{ hours: number; google_sub: string }>(
      `SELECT (extract(epoch FROM s.expires_at - s.created_at) / 3600)::int AS hours, u.google_sub
       FROM staff_session s JOIN app_user u ON u.id = s.user_id WHERE s.id = $1`,
      sessionWhere(token)
    );
    expect(row).toEqual({ hours: 12, google_sub: 'dev:curator@example.com' });
    expect(await q(`SELECT 1 FROM staff_session WHERE id = convert_to($1, 'UTF8')`, [token])).toEqual([]);
    expect(await count('audit_log')).toBe(audits + 1);
    expect((await q(`SELECT action, after FROM audit_log ORDER BY id DESC LIMIT 1`))[0]).toEqual({ action: 'staff.sign_in', after: { method: 'dev' } });
  });

  it('a second sign-in reuses the same user', async () => {
    await signIn('again@example.com', 'curator');
    await signIn('again@example.com', 'curator');
    expect(await q(`SELECT count(*)::int AS n FROM app_user WHERE email = 'again@example.com'`)).toEqual([{ n: 1 }]);
  });

  it('refuses an email not on the allowlist: 403, no cookie, no user, no session', async () => {
    const before = [await count('staff_session'), await count('app_user')];
    const res = await devPost(post({ email: 'stranger@example.com' }), CTX);
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect([await count('staff_session'), await count('app_user')]).toEqual(before);
  });

  it('applies the Origin and JSON checks of every admin write (plan 2.4)', async () => {
    await allow('owner@example.com', 'owner');
    const body = { email: 'owner@example.com' };
    expect((await devPost(post(body, { origin: 'https://evil.example' }), CTX)).status).toBe(403);
    expect((await devPost(new Request(`${ORIGIN}/api/auth/dev`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), CTX)).status).toBe(403);
    expect((await devPost(post(body, { 'content-type': 'text/plain' }), CTX)).status).toBe(415);
    expect((await devPost(post('not json'), CTX)).status).toBe(400);
    expect((await devPost(post({ email: 'owner@example.com', role: 'owner' }), CTX)).status).toBe(400);
  });
});

describe('requireStaff (plan 2.3, 2.4)', () => {
  it('refuses no cookie, a malformed cookie and an unknown token with 401', async () => {
    for (const token of [null, 'short', 'A'.repeat(43)]) {
      const check = await requireStaff(adminRequest(token), 'curator');
      expect(check.ok).toBe(false);
      if (!check.ok) expect(check.response.status).toBe(401);
    }
  });

  it('accepts a signed-in curator, returns who it is and records the request for the idle timeout', async () => {
    const token = await signIn('reader@example.com', 'curator');
    await q(`UPDATE staff_session SET last_seen_at = now() - interval '1 hour' WHERE id = $1`, sessionWhere(token));
    const check = await requireStaff(adminRequest(token), 'curator');
    expect(check).toMatchObject({ ok: true, staff: { email: 'reader@example.com', role: 'curator' } });
    const [row] = await q<{ fresh: boolean }>(`SELECT last_seen_at > now() - interval '1 minute' AS fresh FROM staff_session WHERE id = $1`, sessionWhere(token));
    expect(row?.fresh).toBe(true);
  });

  it('refuses a lower role with 403 and accepts a higher one', async () => {
    const curator = await signIn('low@example.com', 'curator');
    const owner = await signIn('high@example.com', 'owner');
    const low = await requireStaff(adminRequest(curator), 'approver');
    expect(low.ok ? 200 : low.response.status).toBe(403);
    expect((await requireStaff(adminRequest(owner), 'approver')).ok).toBe(true);
  });

  it('reads the allowlist on every request: a role change applies next time, removal ends the session', async () => {
    const token = await signIn('moving@example.com', 'curator');
    expect((await requireStaff(adminRequest(token), 'approver')).ok).toBe(false);
    await q(`UPDATE staff_allowlist SET role = 'approver' WHERE email_lower = 'moving@example.com'`);
    expect(await requireStaff(adminRequest(token), 'approver')).toMatchObject({ ok: true, staff: { role: 'approver' } });
    await q(`DELETE FROM staff_allowlist WHERE email_lower = 'moving@example.com'`);
    const after = await requireStaff(adminRequest(token), 'curator');
    expect(after.ok ? 200 : after.response.status).toBe(401);
  });

  it('refuses a revoked, expired, idle or deleted-user session with 401', async () => {
    const cases: [string, string][] = [
      ['revoked', `UPDATE staff_session SET revoked_at = now() WHERE id = $1`],
      ['expired', `UPDATE staff_session SET created_at = now() - interval '13 hours', expires_at = now() - interval '1 hour' WHERE id = $1`],
      ['idle', `UPDATE staff_session SET last_seen_at = now() - interval '121 minutes' WHERE id = $1`],
      ['deleted', `UPDATE app_user SET deleted_at = now() WHERE id = (SELECT user_id FROM staff_session WHERE id = $1)`]
    ];
    for (const [name, update] of cases) {
      const token = await signIn(`${name}@example.com`, 'owner');
      expect((await requireStaff(adminRequest(token), 'curator')).ok).toBe(true);
      await q(update, sessionWhere(token));
      const check = await requireStaff(adminRequest(token), 'curator');
      expect([name, check.ok ? 200 : check.response.status]).toEqual([name, 401]);
    }
  });

  it('keeps a session that is just inside the idle limit from ops_setting', async () => {
    const token = await signIn('active@example.com', 'curator');
    await q(`UPDATE staff_session SET last_seen_at = now() - interval '119 minutes' WHERE id = $1`, sessionWhere(token));
    expect((await requireStaff(adminRequest(token), 'curator')).ok).toBe(true);
  });

  it('refuses a write from another origin, without an Origin, or without a JSON body, before reading the session', async () => {
    const token = await signIn('writer@example.com', 'owner');
    const status = async (headers: Record<string, string>) => {
      const check = await requireStaff(adminRequest(token, { method: 'POST', headers }), 'curator');
      return check.ok ? 200 : check.response.status;
    };
    expect(await status({ origin: 'https://evil.example', 'content-type': 'application/json' })).toBe(403);
    expect(await status({ 'content-type': 'application/json' })).toBe(403);
    expect(await status({ origin: ORIGIN, 'content-type': 'text/plain' })).toBe(415);
    expect(await status({ origin: ORIGIN })).toBe(415);
    expect(await status({ origin: ORIGIN, 'content-type': 'application/json; charset=utf-8' })).toBe(200);
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const check = await requireStaff(adminRequest(token, { method, headers: { 'content-type': 'application/json' } }), 'curator');
      expect([method, check.ok ? 200 : check.response.status]).toEqual([method, 403]);
    }
  });

  it('refuses every write when PUBLIC_ORIGIN is not configured', async () => {
    const token = await signIn('noorigin@example.com', 'owner');
    useConfig(configFor({ WFK_ENV: 'ci' }));
    const check = await requireStaff(adminRequest(token, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' } }), 'curator');
    expect(check.ok ? 200 : check.response.status).toBe(403);
    expect((await requireStaff(adminRequest(token), 'curator')).ok).toBe(true);
  });
});

describe('POST /api/auth/signout (plan 2.2)', () => {
  const cleared = /^__Host-wfk_staff=; Max-Age=0; Path=\/; HttpOnly; Secure; SameSite=Lax$/;
  const signOut = (token: string | null, headers: Record<string, string> = {}) =>
    signOutPost(
      new Request(`${ORIGIN}/api/auth/signout`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { cookie: `${STAFF_COOKIE}=${token}` } : {}), ...headers },
        body: '{}'
      }),
      CTX
    );
  const lastAudit = async () => (await q(`SELECT action, actor_id, entity, entity_id, before, after FROM audit_log ORDER BY id DESC LIMIT 1`))[0];

  it('revokes the session, clears the cookie and writes one staff.sign_out audit row; the token is refused afterwards', async () => {
    const token = await signIn('leaver@example.com', 'approver');
    expect((await requireStaff(adminRequest(token), 'curator')).ok).toBe(true);
    const audits = await count('audit_log');
    const res = await signOut(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('set-cookie')).toMatch(cleared);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const [row] = await q<{ revoked: boolean; user_id: string }>(`SELECT revoked_at IS NOT NULL AS revoked, user_id FROM staff_session WHERE id = $1`, sessionWhere(token));
    expect(row?.revoked).toBe(true);
    expect(await count('audit_log')).toBe(audits + 1);
    expect(await lastAudit()).toEqual({ action: 'staff.sign_out', actor_id: row?.user_id, entity: 'app_user', entity_id: row?.user_id, before: null, after: null });
    const check = await requireStaff(adminRequest(token), 'curator');
    expect(check.ok ? 200 : check.response.status).toBe(401);
  });

  it('leaves the user\'s other sessions alone', async () => {
    const first = await signIn('twodevices@example.com', 'curator');
    const second = await signIn('twodevices@example.com', 'curator');
    expect((await signOut(first)).status).toBe(200);
    expect((await requireStaff(adminRequest(second), 'curator')).ok).toBe(true);
  });

  it('with no session, a malformed cookie, an unknown token or one already revoked: 200, cookie cleared, nothing written', async () => {
    const used = await signIn('twice@example.com', 'curator');
    expect((await signOut(used)).status).toBe(200);
    const before = [await count('audit_log'), await count('staff_session')];
    const revokedAt = await q(`SELECT revoked_at FROM staff_session WHERE id = $1`, sessionWhere(used));
    for (const token of [null, 'short', 'x'.repeat(43), used]) {
      const res = await signOut(token);
      expect([token, res.status]).toEqual([token, 200]);
      expect(res.headers.get('set-cookie')).toMatch(cleared);
    }
    expect([await count('audit_log'), await count('staff_session')]).toEqual(before);
    expect(await q(`SELECT revoked_at FROM staff_session WHERE id = $1`, sessionWhere(used))).toEqual(revokedAt);
  });

  it('refuses another origin, no Origin and a non-JSON body before touching the session', async () => {
    const token = await signIn('stays@example.com', 'curator');
    const audits = await count('audit_log');
    const noOrigin = await signOutPost(
      new Request(`${ORIGIN}/api/auth/signout`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `${STAFF_COOKIE}=${token}` }, body: '{}' }),
      CTX
    );
    for (const [res, status] of [
      [await signOut(token, { origin: 'https://evil.example' }), 403],
      [noOrigin, 403],
      [await signOut(token, { 'content-type': 'text/plain' }), 415]
    ] as const) {
      expect(res.status).toBe(status);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect(await count('audit_log')).toBe(audits);
    expect((await requireStaff(adminRequest(token), 'curator')).ok).toBe(true);
  });

  it('GET is 405 and signs nobody out', async () => {
    const token = await signIn('getter@example.com', 'curator');
    const res = await signOutGet(new Request(`${ORIGIN}/api/auth/signout`, { headers: { cookie: `${STAFF_COOKIE}=${token}` } }), CTX);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((await requireStaff(adminRequest(token), 'curator')).ok).toBe(true);
  });

  it('is served in staging and production too (unlike /api/auth/dev)', async () => {
    const token = await signIn('prodleaver@example.com', 'curator');
    for (const env of ['staging', 'production']) {
      useConfig(configFor({ WFK_ENV: env, PUBLIC_ORIGIN: ORIGIN, ...KEYS }));
      expect([env, (await signOut(null)).status]).toEqual([env, 200]);
    }
    expect((await signOut(token)).status).toBe(200);
    useConfig(devOn());
    const check = await requireStaff(adminRequest(token), 'curator');
    expect(check.ok ? 200 : check.response.status).toBe(401);
  });
});

describe('writeAudit', () => {
  it('writes one row carrying the transaction id of the change it records', async () => {
    const [ours, rowTxid] = await runtime.db.transaction().execute(async (trx) => {
      await writeAudit(trx, { actorId: null, action: 'test.audit', entity: 'product', entityId: 'p1', before: { a: 1 }, after: { a: 2 } });
      const { rows } = await sql<{ txid: string }>`SELECT pg_current_xact_id()::text AS txid`.execute(trx);
      const row = await trx.selectFrom('audit_log').select('txid').where('action', '=', 'test.audit').executeTakeFirstOrThrow();
      return [rows[0]?.txid, row.txid];
    });
    expect(rowTxid).toBe(ours);
    expect((await q(`SELECT entity, entity_id, before, after FROM audit_log WHERE action = 'test.audit'`))[0]).toEqual({
      entity: 'product',
      entity_id: 'p1',
      before: { a: 1 },
      after: { a: 2 }
    });
  });

  it('leaves no row when the transaction rolls back', async () => {
    await expect(
      runtime.db.transaction().execute(async (trx) => {
        await writeAudit(trx, { actorId: null, action: 'test.rolled_back', entity: 'product' });
        throw new Error('the change failed');
      })
    ).rejects.toThrow('the change failed');
    expect(await q(`SELECT 1 FROM audit_log WHERE action = 'test.rolled_back'`)).toEqual([]);
  });

  it('only takes a transaction', () => {
    // @ts-expect-error a Kysely instance is not a Transaction: an audit row is always written inside the change's transaction
    const outside = () => writeAudit(runtime.db, { actorId: null, action: 'test.outside', entity: 'product' });
    expect(outside).toBeTypeOf('function');
  });
});
