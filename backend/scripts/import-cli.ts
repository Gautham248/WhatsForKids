// Shared by csv-import.ts and sales-import.ts: upload, queue, wait for the worker, print the outcome.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PgBoss } from 'pg-boss';
import type { CsvWarning } from '@wfk/core/csv';
import type { ImportKind, ImportError } from '@/src/jobs/import-run';
import { queueImport } from '@/src/jobs/queue-import';
import { bootOrExit } from '@/src/startup';

const WAIT_MS = 5 * 60_000;
const POLL_MS = 1_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Plan 3.5 (finding M2F2): what the import did, not only how many rows it touched. */
export const resultLine = (kind: ImportKind, run: { rows_created: number; rows_updated: number; rows_unchanged: number }) =>
  kind === 'sales' ? `inserted ${run.rows_created}` : `created ${run.rows_created}, updated ${run.rows_updated}, unchanged ${run.rows_unchanged}`;

const printWarnings = (warnings: readonly CsvWarning[]) => {
  if (!warnings.length) return;
  console.info(`[import]: ${warnings.length} warning(s); the import still runs:`);
  for (const w of warnings) console.info(`[import]:   line ${w.line} ${w.column}: ${w.code} (${w.message})`);
};

export const runImportCli = async (kind: ImportKind) => {
  const { values } = parseArgs({ options: { file: { type: 'string' }, by: { type: 'string' } } });
  if (!values.file || !values.by) {
    console.error(`[import]: usage: --file <path.csv> --by <your email>`);
    if (kind === 'sales') {
      console.error(`[import]: sales header: date,brand_id,product_id,order_ref,amount_inr`);
      console.error(`[import]: product_id may be our product id or the product's source_url (matched exactly)`);
    }
    process.exit(2);
  }
  const runtime = await bootOrExit('wfk-cli');
  const boss = new PgBoss({ connectionString: runtime.config.databaseUrl, application_name: 'wfk-cli-boss', max: 1, migrate: false });
  try {
    if (!runtime.objects) throw new Error('object storage is not configured (S3_ENDPOINT)');
    await boss.start();
    const queued = await queueImport({
      db: runtime.db,
      objects: runtime.objects,
      send: (queue, data) => boss.send(queue, data),
      kind,
      bytes: readFileSync(values.file),
      by: values.by
    });
    if (!queued.ok) {
      console.error(`[import]: not queued: ${queued.reason}`);
      process.exitCode = 1;
      return;
    }
    console.info(`[import]: queued run ${queued.runId}; waiting for the worker`);
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const run = await runtime.db
        .selectFrom('import_run')
        .select(['status', 'rows_created', 'rows_updated', 'rows_unchanged', 'errors', 'warnings'])
        .where('id', '=', queued.runId)
        .executeTakeFirstOrThrow();
      if (run.status === 'done' || run.status === 'failed') printWarnings(run.warnings as CsvWarning[]);
      if (run.status === 'done') {
        console.info(`[import]: done, ${resultLine(kind, run)}`);
        return;
      }
      if (run.status === 'failed') {
        const errors = run.errors as ImportError[];
        console.error(`[import]: failed, nothing was written. ${errors.length} error(s):`);
        for (const e of errors) console.error(`[import]:   line ${e.line}${e.column ? ` ${e.column}` : ''}: ${e.code} (${e.message})`);
        process.exitCode = 1;
        return;
      }
      await pause(POLL_MS);
    }
    console.error(`[import]: still not finished after ${WAIT_MS / 60_000} minutes; check import_run ${queued.runId}`);
    process.exitCode = 1;
  } finally {
    await boss.stop({ graceful: false, close: true });
    await runtime.close();
  }
};
