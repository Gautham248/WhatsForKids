// Thin wrappers: the work is in src/jobs. Each reads "now" from the runtime clock.

import { drainPurgeOutbox } from '@/src/jobs/cdn-purge';
import { purgeOldRows } from '@/src/jobs/retention';
import { sweepCatalogue } from '@/src/jobs/sweep';
import type { Runtime } from '@/src/runtime';
import type { CdnPurger } from '@/src/cdn';

export const sweepJob = (runtime: Runtime) => async () => {
  await sweepCatalogue(runtime.db, runtime.clock.now());
};

export const retentionJob = (runtime: Runtime) => async () => {
  await purgeOldRows(runtime.db, runtime.clock.now());
};

export const cdnPurgeJob = (runtime: Runtime, cdn: { purger: CdnPurger; origin: string } | null) => async () => {
  await drainPurgeOutbox(runtime.db, cdn);
};
