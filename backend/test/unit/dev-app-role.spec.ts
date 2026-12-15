// scripts/dev-app-role.ts (M2-T14): the dev Compose step that creates wfk_app. It never runs outside dev, and the
// password is quoted by the server. No role is created here: roles are cluster-wide, so these checks only read.

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRoleSql, ensureAppRole } from '@/scripts/dev-app-role';
import { createTestDb, type TestDb } from '../helpers/test-db';

describe('dev-app-role', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb({ env: 'ci' });
  });
  afterAll(async () => {
    await db?.drop();
  });

  it.each([
    ['staging', { WFK_ENV: 'staging', DATABASE_URL_OWNER: 'postgres://x', WFK_APP_PASSWORD: 'p' }, 'runs only when WFK_ENV=dev'],
    ['production', { WFK_ENV: 'production', DATABASE_URL_OWNER: 'postgres://x', WFK_APP_PASSWORD: 'p' }, 'runs only when WFK_ENV=dev'],
    ['no WFK_ENV', { DATABASE_URL_OWNER: 'postgres://x', WFK_APP_PASSWORD: 'p' }, 'runs only when WFK_ENV=dev'],
    ['no owner URL', { WFK_ENV: 'dev', WFK_APP_PASSWORD: 'p' }, 'DATABASE_URL_OWNER is not set'],
    ['no password (Compose without --env-file)', { WFK_ENV: 'dev', DATABASE_URL_OWNER: 'postgres://x', WFK_APP_PASSWORD: '' }, 'WFK_APP_PASSWORD is not set']
  ])('refuses: %s', async (_name, env, problem) => {
    const result = await ensureAppRole(env);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.problem).toContain(problem);
  });

  it('leaves an existing role as it is', async () => {
    expect(await ensureAppRole({ WFK_ENV: 'dev', DATABASE_URL_OWNER: db.ownerUrl, WFK_APP_PASSWORD: 'never-used' })).toEqual({ ok: true, created: false });
  });

  it('quotes the role name and password on the server', async () => {
    const client = new pg.Client({ connectionString: db.ownerUrl });
    await client.connect();
    try {
      expect(await createRoleSql(client, 'wfk_app', "it's; DROP ROLE x")).toBe(
        "CREATE ROLE wfk_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD 'it''s; DROP ROLE x'"
      );
      expect(await createRoleSql(client, 'Odd Role', 'p')).toContain('CREATE ROLE "Odd Role" ');
    } finally {
      await client.end();
    }
  });
});
