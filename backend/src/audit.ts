// The audit helper (plan 2.3, 3.4). Every admin write records exactly one row, in the same transaction as the write,
// so a rolled-back change leaves no audit row and the row's txid ties it to the change (the four-eyes override in
// migration 0024 relies on that). The parameter is a Transaction, so a call outside one does not compile.
// audit_log is append-only: the app role may only SELECT and INSERT it (0021, 0022).

import type { Transaction } from 'kysely';
import type { DB } from './db/types';

export type AuditEntry = {
  /** app_user.id of the staff member; null only for system actions. */
  actorId: string | null;
  /** Dotted verb, e.g. 'staff.sign_in', 'product.update'. */
  action: string;
  /** The table or kind of thing changed. */
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
};

const asJson = (value: unknown) => (value === undefined ? null : JSON.stringify(value));

export const writeAudit = async (trx: Transaction<DB>, entry: AuditEntry): Promise<void> => {
  await trx
    .insertInto('audit_log')
    .values({
      actor_id: entry.actorId,
      action: entry.action,
      entity: entry.entity,
      entity_id: entry.entityId ?? null,
      before: asJson(entry.before),
      after: asJson(entry.after)
    })
    .execute();
};
