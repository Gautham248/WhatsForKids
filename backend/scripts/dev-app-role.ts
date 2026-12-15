// Dev Compose only (plans/m2-plan.md 5.1, task M2-T14): creates the app role in the dev Postgres container, so
// `--profile dev` starts on a clean machine with web and worker connected as wfk_app, not the owner. Staging and
// production create the role by hand (docs/runbooks/deploy.md "Database roles"); this refuses to run there.
//
//   DATABASE_URL_OWNER  the dev superuser (the Postgres container's own user)
//   WFK_APP_PASSWORD    the password the developer chose, from their uncommitted backend/.env
//
// An existing role is left as it is: its password is never changed here.

import pg from 'pg';
import { APP_ROLE } from '@/src/db/pgboss-install';

/** The CREATE ROLE statement, with the password quoted by the server (format %L). Read-only: it only builds text. */
export const createRoleSql = async (client: pg.Client, role: string, password: string) => {
  const res = await client.query<{ sql: string }>(
    `SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L', $1::text, $2::text) AS sql`,
    [role, password]
  );
  return res.rows[0]?.sql ?? '';
};

export type EnsureResult = { ok: true; created: boolean } | { ok: false; problem: string };

export type RoleEnv = { WFK_ENV?: string; DATABASE_URL_OWNER?: string; WFK_APP_PASSWORD?: string };

export const ensureAppRole = async (env: RoleEnv): Promise<EnsureResult> => {
  if (env.WFK_ENV !== 'dev') return { ok: false, problem: 'runs only when WFK_ENV=dev; staging and production create the role by hand' };
  if (!env.DATABASE_URL_OWNER) return { ok: false, problem: 'DATABASE_URL_OWNER is not set' };
  if (!env.WFK_APP_PASSWORD) return { ok: false, problem: 'WFK_APP_PASSWORD is not set (add it to backend/.env; see .env.example)' };
  const client = new pg.Client({ connectionString: env.DATABASE_URL_OWNER });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
    if (exists.rowCount) return { ok: true, created: false };
    await client.query(await createRoleSql(client, APP_ROLE, env.WFK_APP_PASSWORD));
    return { ok: true, created: true };
  } finally {
    await client.end();
  }
};

if (import.meta.main) {
  const { WFK_ENV, DATABASE_URL_OWNER, WFK_APP_PASSWORD } = process.env;
  const result = await ensureAppRole({ WFK_ENV, DATABASE_URL_OWNER, WFK_APP_PASSWORD });
  if (!result.ok) {
    console.error(`[dev-app-role]: ${result.problem}`);
    process.exit(1);
  }
  console.info(`[dev-app-role]: ${APP_ROLE} ${result.created ? 'created' : 'already exists; left unchanged'}`);
}
