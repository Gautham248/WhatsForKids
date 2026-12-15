// Installs and upgrades pg-boss's own schema as the migration user (plans/m2-plan.md 5.1, M2-T01b). The web app,
// the worker and the CLI connect as wfk_app and start pg-boss with `migrate: false`, so they never need CREATE.
//
// What pg-boss 12.41 does at runtime, checked in node_modules/pg-boss/dist (2026-12-15):
// - createQueue runs DDL only for `partition: true` queues; ours use the default (false), so it is an INSERT.
// - queue_stats partitions are created and dropped only with `persistQueueStats`, which we leave off.
// - TRUNCATE is used only by deleteAllJobs and its relatives, which we never call.
// - Background index builds after an upgrade (the "bam" worker) run only when `migrate` is true, so they run here,
//   and this step waits for them.
// The queues are created here too, so the worker's own createQueue calls find them and change nothing.

import { PgBoss } from 'pg-boss';
import pg from 'pg';
import { QUEUE_OPTIONS, QUEUES, type QueueName } from '../../worker/queues';

export const PGBOSS_SCHEMA = 'pgboss';
export const APP_ROLE = 'wfk_app';

const BAM_POLL_MS = 500;
const BAM_MAX_POLLS = (10 * 60_000) / BAM_POLL_MS; // 10 minutes, counted in polls so no clock is read here (Q3)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForIndexBuilds = async (c: pg.Client) => {
  for (let poll = 0; ; poll++) {
    const { rows } = await c.query<{ pending: number; failed: number }>(
      `SELECT count(*) FILTER (WHERE status IN ('pending', 'in_progress'))::int AS pending,
              count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM ${PGBOSS_SCHEMA}.bam`
    );
    const { pending = 0, failed = 0 } = rows[0] ?? {};
    if (failed > 0) throw new Error(`pg-boss: ${failed} background index build(s) failed; see ${PGBOSS_SCHEMA}.bam`);
    if (pending === 0) return;
    if (poll >= BAM_MAX_POLLS) throw new Error(`pg-boss: ${pending} background index build(s) still running after 10 minutes`);
    await sleep(BAM_POLL_MS);
  }
};

/** Creates or upgrades the pgboss schema, creates our queues, and grants wfk_app what it needs at runtime. */
export const installPgBoss = async (ownerUrl: string): Promise<void> => {
  const boss = new PgBoss({
    connectionString: ownerUrl,
    application_name: 'wfk-migrate-boss',
    max: 2,
    migrate: true,
    supervise: false,
    schedule: false
  });
  const errors: Error[] = [];
  boss.on('error', (err: Error) => errors.push(err));
  const c = new pg.Client({ connectionString: ownerUrl, application_name: 'wfk-migrate' });
  await c.connect();
  try {
    await boss.start();
    try {
      for (const name of Object.values(QUEUES) as QueueName[]) await boss.createQueue(name, QUEUE_OPTIONS[name]);
      // The builds run in this pg-boss instance, so wait while it is still started.
      await waitForIndexBuilds(c);
    } finally {
      await boss.stop({ graceful: true, timeout: 30_000 });
    }
    if (errors.length) throw errors[0];
    await c.query(`GRANT USAGE ON SCHEMA ${PGBOSS_SCHEMA} TO ${APP_ROLE}`);
    await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${PGBOSS_SCHEMA} TO ${APP_ROLE}`);
    await c.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${PGBOSS_SCHEMA} TO ${APP_ROLE}`);
  } finally {
    await c.end();
  }
};
