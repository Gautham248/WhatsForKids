// Creates the queues and schedules and starts the handlers on a started pg-boss instance.

import type { PgBoss } from 'pg-boss';
import { cloudflarePurger, type CdnPurger } from '@/src/cdn';
import type { Runtime } from '@/src/runtime';
import { cdnPurgeJob, retentionJob, sweepJob } from './jobs/catalogue';
import { importJob } from './jobs/imports';
import { QUEUE_OPTIONS, QUEUES, SCHEDULES, type QueueName } from './queues';

export type WorkerDeps = { cdn?: { purger: CdnPurger; origin: string } | null };

const defaultCdn = (runtime: Runtime) => {
  const { cdn, cloudflareApiToken } = runtime.config;
  return cdn && cloudflareApiToken
    ? { purger: cloudflarePurger({ zoneId: cdn.zoneId, token: cloudflareApiToken, fetch: runtime.egress }), origin: cdn.publicOrigin }
    : null;
};

export const setUpWorker = async (boss: PgBoss, runtime: Runtime, deps: WorkerDeps = {}) => {
  for (const name of Object.values(QUEUES) as QueueName[]) await boss.createQueue(name, QUEUE_OPTIONS[name]);
  const cdn = deps.cdn === undefined ? defaultCdn(runtime) : deps.cdn;
  await boss.work(QUEUES.csvImport, importJob(runtime));
  await boss.work(QUEUES.salesImport, importJob(runtime));
  await boss.work(QUEUES.sweep, sweepJob(runtime));
  await boss.work(QUEUES.retention, retentionJob(runtime));
  await boss.work(QUEUES.cdnPurge, cdnPurgeJob(runtime, cdn));
  for (const s of SCHEDULES) await boss.schedule(s.name, s.cron, null, s.options);
};
