// csv.import and sales.import (plan 8.6): one import_run row per uploaded file. The job reads the file from private
// object storage, validates and applies it all-or-nothing, and writes the outcome back to the row: rows_ok, or the
// error list (line, column, code and a fixed message; never a cell's value).

import { sql } from 'kysely';
import type { CsvError } from '@wfk/core/csv';
import { importProductsCsv } from '../csv/products';
import { importSalesCsv } from '../csv/sales';
import type { Db } from '../db/client';
import { log } from '../log';
import type { ObjectStore } from '../storage';

export type ImportKind = 'products' | 'sales';
type RunErrorCode = 'file_missing' | 'not_utf8' | 'apply_failed';
/** A file that cannot be read or applied gets one error at line 0, with no detail from the failure itself. */
export type ImportError = CsvError | { line: 0; column: ''; code: RunErrorCode; message: string };
export type ImportOutcome = { status: 'done'; rowsOk: number } | { status: 'failed'; errors: ImportError[] };

const RUN_ERROR_MESSAGES: Record<RunErrorCode, string> = {
  file_missing: 'the uploaded file was not found',
  not_utf8: 'the file is not UTF-8 text',
  apply_failed: 'the database refused the file; nothing was written'
};
const runFailed = (code: RunErrorCode): ImportOutcome => ({
  status: 'failed',
  errors: [{ line: 0, column: '', code, message: RUN_ERROR_MESSAGES[code] }]
});

const readText = async (objects: ObjectStore, key: string): Promise<{ ok: true; text: string } | { ok: false; code: RunErrorCode }> => {
  const obj = await objects.get(key);
  if (!obj) return { ok: false, code: 'file_missing' };
  const bytes = new Uint8Array(await new Response(obj.body).arrayBuffer());
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, code: 'not_utf8' };
  }
};

export const runImport = async (db: Db, objects: ObjectStore, runId: string, at: Date): Promise<ImportOutcome> => {
  const run = await db
    .updateTable('import_run')
    .set({ status: 'running' })
    .where('id', '=', runId)
    .where('status', 'in', ['queued', 'running'])
    .returning(['kind', 'file_key'])
    .executeTakeFirst();
  if (!run) {
    log.info('jobs/import', 'skipped', { reason: 'not_queued' });
    return { status: 'failed', errors: [] };
  }
  const finish = async (outcome: ImportOutcome) => {
    await db
      .updateTable('import_run')
      .set({
        status: outcome.status,
        rows_ok: outcome.status === 'done' ? outcome.rowsOk : 0,
        errors: JSON.stringify(outcome.status === 'failed' ? outcome.errors : []),
        finished_at: sql`now()`
      })
      .where('id', '=', runId)
      .execute();
    log.info('jobs/import', 'finished', { kind: run.kind, status: outcome.status, errors: outcome.status === 'failed' ? outcome.errors.length : 0 });
    return outcome;
  };

  const file = await readText(objects, run.file_key);
  if (!file.ok) return finish(runFailed(file.code));
  const { text } = file;
  try {
    if (run.kind === 'products') {
      const r = await importProductsCsv(db, text, at);
      return finish(r.ok ? { status: 'done', rowsOk: r.created + r.updated + r.unchanged } : { status: 'failed', errors: r.errors });
    }
    const r = await importSalesCsv(db, text, at);
    return finish(r.ok ? { status: 'done', rowsOk: r.inserted } : { status: 'failed', errors: r.errors });
  } catch (e) {
    // A database rule refused the file (for example the synthetic guard in production). Nothing was written.
    log.error('jobs/import', 'apply_failed', e);
    return finish(runFailed('apply_failed'));
  }
};
