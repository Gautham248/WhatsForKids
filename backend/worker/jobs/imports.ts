// csv.import and sales.import: the job data is the import_run id only (never file contents).

import type { Job } from 'pg-boss';
import { z } from 'zod';
import { runImport } from '@/src/jobs/import-run';
import { log } from '@/src/log';
import type { Runtime } from '@/src/runtime';

const importData = z.object({ runId: z.uuid() }).strict();

export const importJob = (runtime: Runtime) => async (jobs: Job<unknown>[]) => {
  for (const job of jobs) {
    const data = importData.safeParse(job.data);
    if (!data.success) {
      log.info('jobs/import', 'bad_job_data', { queue: job.name });
      continue;
    }
    // Without storage the file cannot be read; throwing lets pg-boss retry once storage is configured.
    if (!runtime.objects) throw new Error('object storage is not configured');
    await runImport(runtime.db, runtime.objects, data.data.runId, runtime.clock.now());
  }
};
