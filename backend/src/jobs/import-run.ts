// csv.import and sales.import (plan 8.6): one import_run row per uploaded file. The job reads the file from private
// object storage, validates and applies it all-or-nothing, and writes the outcome back to the row: the created,
// updated and unchanged counts (rows_ok is their total) and any warnings, or the error list. Errors and warnings are
// line, column, code and a fixed message; never a cell's value.

import { sql } from 'kysely';
import type { CsvError, CsvWarning } from '@wfk/core/csv';
import { importProductsCsv } from '../csv/products';
import { importSalesCsv } from '../csv/sales';
import type { Db } from '../db/client';
import { log } from '../log';
import type { ObjectStore } from '../storage';

export type ImportKind = 'products' | 'sales';
type RunErrorCode = 'file_missing' | 'not_utf8' | 'apply_failed';
/** A file that cannot be read or applied gets one error at line 0, with no detail from the failure itself. */
export type ImportError = CsvError | { line: 0; column: ''; code: RunErrorCode; message: string };
export type ImportCounts = { created: number; updated: number; unchanged: number };
export type ImportOutcome =
  | { status: 'done'; counts: ImportCounts; warnings: CsvWarning[] }
  | { status: 'failed'; errors: ImportError[]; warnings: CsvWarning[] };

const RUN_ERROR_MESSAGES: Record<RunErrorCode, string> = {
  file_missing: 'the uploaded file was not found',
  not_utf8: 'the file is not UTF-8 text',
  apply_failed: 'the database refused the file; nothing was written'
};
const runFailed = (code: RunErrorCode): ImportOutcome => ({
  status: 'failed',
  errors: [{ line: 0, column: '', code, message: RUN_ERROR_MESSAGES[code] }],
  warnings: []
});
const NO_COUNTS: ImportCounts = { created: 0, updated: 0, unchanged: 0 };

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
    return { status: 'failed', errors: [], warnings: [] };
  }
  const finish = async (outcome: ImportOutcome) => {
    const counts = outcome.status === 'done' ? outcome.counts : NO_COUNTS;
    await db
      .updateTable('import_run')
      .set({
        status: outcome.status,
        rows_ok: counts.created + counts.updated + counts.unchanged,
        rows_created: counts.created,
        rows_updated: counts.updated,
        rows_unchanged: counts.unchanged,
        errors: JSON.stringify(outcome.status === 'failed' ? outcome.errors : []),
        warnings: JSON.stringify(outcome.warnings),
        finished_at: sql`now()`
      })
      .where('id', '=', runId)
      .execute();
    log.info('jobs/import', 'finished', {
      kind: run.kind,
      status: outcome.status,
      errors: outcome.status === 'failed' ? outcome.errors.length : 0,
      warnings: outcome.warnings.length
    });
    return outcome;
  };

  const file = await readText(objects, run.file_key);
  if (!file.ok) return finish(runFailed(file.code));
  const { text } = file;
  try {
    if (run.kind === 'products') {
      const r = await importProductsCsv(db, text, at);
      return finish(
        r.ok
          ? { status: 'done', counts: { created: r.created, updated: r.updated, unchanged: r.unchanged }, warnings: r.warnings }
          : { status: 'failed', errors: r.errors, warnings: r.warnings }
      );
    }
    // A sales row is only ever inserted: it counts as created.
    const r = await importSalesCsv(db, text, at);
    return finish(r.ok ? { status: 'done', counts: { ...NO_COUNTS, created: r.inserted }, warnings: [] } : { status: 'failed', errors: r.errors, warnings: [] });
  } catch (e) {
    // A database rule refused the file (for example the synthetic guard in production). Nothing was written.
    log.error('jobs/import', 'apply_failed', e);
    return finish(runFailed('apply_failed'));
  }
};
