// Runs once per test:schema or test:parity run: removes test databases left by an interrupted run, then builds the migrated
// template that every test file copies. Teardown drops every wfk_test_ database again.

import { runMigrations } from '../../src/db/migrations';
import { dropDatabase, serverUrl, TEMPLATE_DB, TEST_DB_PREFIX, withServer } from './test-db';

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
  await withServer((c) => c.query(`CREATE DATABASE "${TEMPLATE_DB}"`));
  // The template has no deployment_env row: each test file names its own environment.
  await runMigrations({ databaseUrl: serverUrl(TEMPLATE_DB), direction: 'up', count: Infinity });
};

export const teardown = async () => {
  await dropAllTestDatabases();
};

