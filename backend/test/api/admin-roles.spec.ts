// Plan 2.3: every route under backend/app/api/admin/ calls requireStaff before anything else. The route list is read
// from the folder, so a new route is covered by the session checks without editing this file; it must also be given its
// lowest allowed role in MIN_ROLE below, or the test fails. The walker itself is checked against app/api too.
// POST /api/auth/signout sits outside api/admin and has no role floor: the last block checks it for every role.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as signOutGet, POST as signOutPost } from '@/app/api/auth/signout/route';
import { requireStaff, STAFF_ROLES, type StaffRole } from '@/src/auth/require-staff';
import { STAFF_COOKIE, startStaffSession } from '@/src/auth/staff-session';
import { loadConfig } from '@/src/config';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { createTestDb, type TestDb } from '../helpers/test-db';

const APP = join(import.meta.dirname, '..', '..', 'app');
const ADMIN = join(APP, 'api', 'admin');
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const ORIGIN = 'http://localhost:3100';

/**
 * The lowest role each admin route lets in at all (plan 2.3). A route whose floor is above curator is also called by a
 * curator and must answer 403. Finer rules inside a route (stages: publishing needs an approver) are tested with it.
 */
const MIN_ROLE: Record<string, StaffRole> = {
  'api/admin/stages/route.ts': 'curator',
  'api/admin/products/[id]/route.ts': 'curator',
  'api/admin/products/[id]/purchase-route/route.ts': 'curator',
  'api/admin/products/[id]/profile/route.ts': 'curator',
  'api/admin/products/[id]/reason-lines/route.ts': 'curator',
  'api/admin/products/[id]/reason-lines/[lineId]/route.ts': 'curator'
};

const routeFiles = (dir: string): string[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir, { withFileTypes: true, recursive: true })
        .filter((e) => e.isFile() && e.name === 'route.ts')
        .map((e) => join(e.parentPath, e.name))
        .sort();

const adminRoutes = routeFiles(ADMIN).map((file) => ({ file, name: relative(APP, file) }));

let testDb: TestDb;
let runtime: Runtime;
beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url, PUBLIC_ORIGIN: ORIGIN }), 'wfk-test');
  setRuntime(runtime);
});
afterAll(async () => {
  setRuntime(undefined);
  await runtime.close();
  await testDb.drop();
});

describe('the route walker', () => {
  it('finds route files (checked on app/api, which has routes today)', () => {
    expect(routeFiles(join(APP, 'api')).map((f) => relative(APP, f))).toContain(join('api', 'auth', 'dev', 'route.ts'));
  });
});

describe.skipIf(adminRoutes.length === 0)('every admin route refuses a request without a staff session', () => {
  it.each(adminRoutes)('$name has a lowest role in MIN_ROLE', ({ name }) => {
    expect(MIN_ROLE[name], `add ${name} to MIN_ROLE`).toBeDefined();
  });

  it.each(adminRoutes.filter(({ name }) => MIN_ROLE[name] && MIN_ROLE[name] !== 'curator'))('$name refuses a curator with 403', async ({ file }) => {
    const email = 'roles-curator@example.com';
    await testDb.client.query(`INSERT INTO staff_allowlist (email_lower, role) VALUES ($1, 'curator') ON CONFLICT DO NOTHING`, [email]);
    const user = await testDb.client.query<{ id: string }>(
      `INSERT INTO app_user (google_sub, email, role) VALUES ($1, $2, 'curator') ON CONFLICT (google_sub) DO UPDATE SET email = $2 RETURNING id`,
      [`dev:${email}`, email]
    );
    const { token } = await startStaffSession(runtime.db, user.rows[0]?.id ?? '');
    const mod = (await import(file)) as Partial<Record<(typeof METHODS)[number], (req: Request, ctx: unknown) => Promise<Response>>>;
    const ctx = { params: Promise.resolve(new Proxy({}, { get: () => '00000000-0000-0000-0000-000000000000' })) };
    for (const method of METHODS) {
      const handler = mod[method];
      if (!handler) continue;
      const write = method !== 'GET' && method !== 'HEAD';
      const headers = { cookie: `${STAFF_COOKIE}=${token}`, ...(write ? { origin: ORIGIN, 'content-type': 'application/json' } : {}) };
      const res = await handler(new Request(`${ORIGIN}/${relative(APP, file)}`, { method, headers, body: write ? '{}' : undefined }), ctx);
      expect([method, res.status]).toEqual([method, 403]);
    }
  });

  it.each(adminRoutes)('$name imports requireStaff', ({ file }) => {
    expect(readFileSync(file, 'utf8')).toMatch(/import \{[^}]*\brequireStaff\b[^}]*\} from '@\/src\/auth\/require-staff'/);
  });

  it.each(adminRoutes)('$name: no session is 401; a write from another origin is 403; a non-JSON write is 415', async ({ file }) => {
    const mod = (await import(file)) as Partial<Record<(typeof METHODS)[number], (req: Request, ctx: unknown) => Promise<Response>>>;
    const ctx = { params: Promise.resolve(new Proxy({}, { get: () => '00000000-0000-0000-0000-000000000000' })) };
    for (const method of METHODS) {
      const handler = mod[method];
      if (!handler) continue;
      const write = method !== 'GET' && method !== 'HEAD';
      const url = `${ORIGIN}/${relative(APP, file)}`;
      const plain = await handler(new Request(url, { method, headers: write ? { origin: ORIGIN, 'content-type': 'application/json' } : {}, body: write ? '{}' : undefined }), ctx);
      expect([method, plain.status]).toEqual([method, 401]);
      if (!write) continue;
      const foreign = await handler(new Request(url, { method, headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' }), ctx);
      expect([method, foreign.status]).toEqual([method, 403]);
      const text = await handler(new Request(url, { method, headers: { origin: ORIGIN, 'content-type': 'text/plain' }, body: '{}' }), ctx);
      expect([method, text.status]).toEqual([method, 415]);
    }
  });
});

describe('POST /api/auth/signout, for every role (plan 2.2)', () => {
  const CTX = { params: Promise.resolve({}) };
  const sessionFor = async (role: StaffRole) => {
    const email = `signout-${role}@example.com`;
    await testDb.client.query(`INSERT INTO staff_allowlist (email_lower, role) VALUES ($1, $2) ON CONFLICT (email_lower) DO UPDATE SET role = $2`, [email, role]);
    const user = await testDb.client.query<{ id: string }>(
      `INSERT INTO app_user (google_sub, email, role) VALUES ($1, $2, $3) ON CONFLICT (google_sub) DO UPDATE SET email = $2 RETURNING id`,
      [`dev:${email}`, email, role]
    );
    return (await startStaffSession(runtime.db, user.rows[0]?.id ?? '')).token;
  };
  const request = (method: string, token: string | null, origin = ORIGIN) =>
    new Request(`${ORIGIN}/api/auth/signout`, {
      method,
      headers: { ...(token ? { cookie: `${STAFF_COOKIE}=${token}` } : {}), ...(method === 'POST' ? { origin, 'content-type': 'application/json' } : {}) },
      body: method === 'POST' ? '{}' : undefined
    });
  const status = async (token: string) => {
    const check = await requireStaff(request('GET', token), 'curator');
    return check.ok ? 200 : check.response.status;
  };

  it.each(STAFF_ROLES)('%s: GET is 405, another origin is 403, POST signs out and the session is refused after', async (role) => {
    const token = await sessionFor(role);
    expect((await signOutGet(request('GET', token), CTX)).status).toBe(405);
    expect((await signOutPost(request('POST', token, 'https://evil.example'), CTX)).status).toBe(403);
    expect(await status(token)).toBe(200);
    expect((await signOutPost(request('POST', token), CTX)).status).toBe(200);
    expect(await status(token)).toBe(401);
  });

  it('without a session: 200 and the cookie cleared', async () => {
    const res = await signOutPost(request('POST', null), CTX);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/^__Host-wfk_staff=; Max-Age=0;/);
  });
});
