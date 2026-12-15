// The worker process (plan 3, T17): pg-boss jobs over the same database as the web app. pg-boss keeps its own tables
// in the `pgboss` schema. The worker connects as wfk_app and never creates or upgrades that schema (`migrate: false`):
// `db:migrate` does, as the migration user (src/db/pgboss-install.ts, plans/m2-plan.md 5.1).

import { PgBoss } from 'pg-boss';
import { log } from '@/src/log';
import { bootOrExit } from '@/src/startup';
import { setUpWorker } from './setup';

const main = async () => {
  const runtime = await bootOrExit('wfk-worker');
  const boss = new PgBoss({ connectionString: runtime.config.databaseUrl, application_name: 'wfk-worker-boss', max: 4, migrate: false });
  boss.on('error', (err) => log.error('worker', 'pg_boss_error', err));
  await boss.start();
  await setUpWorker(boss, runtime);
  log.info('worker', 'started', {});

  const stop = async () => {
    log.info('worker', 'stopping', {});
    await boss.stop({ graceful: true, timeout: 30_000 });
    await runtime.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
};

void main();
