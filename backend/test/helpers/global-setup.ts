// Runs once per test:schema or test:parity run: removes test databases left by an interrupted run, then builds the migrated
// template that every test file copies. Teardown drops every wfk_test_ database again.

import { runMigrations } from '../../src/db/migrations';
import { installPgBoss } from '../../src/db/pgboss-install';
import { dropDatabase, ensureAppRole, serverUrl, TEMPLATE_DB, TEST_DB_PREFIX, withServer } from './test-db';

const dropAllTestDatabases = () =>
  withServer(async (c) => {
    const { rows } = await c.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datname LIKE $1 ORDER BY datname`,
      [`${TEST_DB_PREFIX.replaceAll('_', '\\_')}%`]
    );
    for (const { datname } of rows) await dropDatabase(c, datname);
  });

export const setup = async () => {
  await dropAllTestDatabases();
  await ensureAppRole();
  await withServer((c) => c.query(`CREATE DATABASE "${TEMPLATE_DB}"`));
  // The template has no deployment_env row: each test file names its own environment. It is migrated, and pg-boss
  // installed, as the migration user, the same way db:migrate does it (plans/m2-plan.md 5.1).
  await runMigrations({ databaseUrl: serverUrl(TEMPLATE_DB), direction: 'up', count: Infinity });
  await installPgBoss(serverUrl(TEMPLATE_DB));
};

export const teardown = async () => {
  await dropAllTestDatabases();
};

