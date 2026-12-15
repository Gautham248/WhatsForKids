// Plan 2.3: every route under backend/app/api/admin/ calls requireStaff before anything else. The route list is read
// from the folder, so a new route is covered without editing this file. Until the first admin route lands (M2-T05)
// the list is empty; the walker itself is checked against app/api so an empty list cannot hide a broken walker.
// M2-T04 adds POST /api/auth/signout (and GET 405) to the cases below.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '@/src/config';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { createTestDb, type TestDb } from '../helpers/test-db';

const APP = join(import.meta.dirname, '..', '..', 'app');
const ADMIN = join(APP, 'api', 'admin');
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const ORIGIN = 'http://localhost:3100';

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
