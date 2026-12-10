// The worker process (plan 3, T17): pg-boss jobs over the same database as the web app. pg-boss keeps its own tables
// in the `pgboss` schema, which it creates on first start.

import { PgBoss } from 'pg-boss';
import { log } from '@/src/log';
import { bootOrExit } from '@/src/startup';
import { setUpWorker } from './setup';

const main = async () => {
  const runtime = await bootOrExit('wfk-worker');
  const boss = new PgBoss({ connectionString: runtime.config.databaseUrl, application_name: 'wfk-worker-boss', max: 4 });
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
