// Queues an uploaded CSV file (plan 8.6, M1 CLI; M2's admin screen will call the same function). The file goes to
// private storage under imports/<uuid>.csv, an import_run row records it, and the job carries the run id only.

import { randomUUID } from 'node:crypto';
import { CSV_MAX_BYTES } from '@wfk/core/csv';
import type { Db } from '../db/client';
import type { ObjectStore } from '../storage';
import type { ImportKind } from './import-run';

export type QueueImportResult = { ok: true; runId: string } | { ok: false; reason: 'file_too_large' | 'unknown_operator' };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

export const queueImport = async ({
  db,
  objects,
  send,
  kind,
  bytes,
  by
}: {
  db: Db;
  objects: ObjectStore;
  /** Sends the pg-boss job; returns its id. */
  send: (queue: 'csv.import' | 'sales.import', data: { runId: string }) => Promise<string | null>;
  kind: ImportKind;
  bytes: Uint8Array<ArrayBuffer>;
  /** The operator's email. Linked to their staff account when one exists (M2); always kept in audit_log. */
  by: string;
}): Promise<QueueImportResult> => {
  if (bytes.length > CSV_MAX_BYTES) return { ok: false, reason: 'file_too_large' };
  if (!EMAIL.test(by)) return { ok: false, reason: 'unknown_operator' };
  const staff = await db
    .selectFrom('app_user')
    .select('id')
    .where((eb) => eb(eb.fn('lower', ['email']), '=', by.toLowerCase()))
    .where('role', '<>', 'parent')
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  const runId = randomUUID();
  const fileKey = `imports/${runId}.csv`;
  await objects.put(fileKey, bytes, 'text/csv; charset=utf-8');
  await db.transaction().execute(async (trx) => {
    await trx.insertInto('import_run').values({ id: runId, kind, file_key: fileKey, created_by: staff?.id ?? null }).execute();
    await trx
      .insertInto('audit_log')
      .values({ actor_id: staff?.id ?? null, action: 'import.queued', entity: 'import_run', entity_id: runId, after: JSON.stringify({ kind, by }) })
      .execute();
  });
  await send(kind === 'products' ? 'csv.import' : 'sales.import', { runId });
  return { ok: true, runId };
};
