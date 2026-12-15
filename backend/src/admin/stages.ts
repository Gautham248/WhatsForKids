// Stage moves on the pipeline board (plans/m2-plan.md 3.1, task M2-T05), ported from the demo's moveTo
// (apps/demo/lib/admin.ts). The workflow rules live here: moving forward past a stage needs a recorded reason (B3),
// and publishing or unpublishing needs an approver (plan 2.3: curators move "stages only"). The publish gate does
// not: it is the SQL trigger on product.status (enforce_publish_gate), so a failing publish is refused by the
// database and this code only reports the trigger's own list. There is no TypeScript copy of the gate (PD7).

import type { Transaction } from 'kysely';
import { writeAudit } from '../audit';
import { roleAtLeast, type Staff, type StaffRole } from '../auth/require-staff';
import type { Db } from '../db/client';
import type { DB, ProductStatus } from '../db/types';

/** The pipeline in order; `suspended` sits outside it (taken off sale, with a reason). Same order as the enum. */
export const PIPELINE = ['discovered', 'screened', 'selected', 'evidence_check', 'expert_review', 'commercial_onboarding', 'published'] as const satisfies readonly ProductStatus[];
export const STAGE_STATUSES = [...PIPELINE, 'suspended'] as const satisfies readonly ProductStatus[];

const ON_SALE: ReadonlySet<ProductStatus> = new Set(['published', 'suspended']);
const DEFAULT_SUSPEND_REASON = 'Unpublished by admin';

/** Plan 2.3: any move into or out of `published` or `suspended` (publish, unpublish, re-list) needs an approver. */
export const roleForMove = (from: ProductStatus, to: ProductStatus): StaffRole => (ON_SALE.has(from) || ON_SALE.has(to) ? 'approver' : 'curator');

/** B3, as in the demo: forward by more than one stage, or back from suspended to past the second stage. */
export const isSkip = (from: ProductStatus, to: ProductStatus) => {
  const fi = PIPELINE.indexOf(from as (typeof PIPELINE)[number]);
  const ti = PIPELINE.indexOf(to as (typeof PIPELINE)[number]);
  if (to === 'suspended') return false;
  if (from === 'suspended') return to !== 'published' && ti > 1;
  return fi >= 0 && ti > fi + 1;
};

export type MoveInput = { productId: string; to: ProductStatus; reason: string };
export type MoveResult =
  | { ok: true; from: ProductStatus; to: ProductStatus }
  | { ok: false; code: 'not_found' | 'forbidden' | 'same_stage' | 'skip_reason_required' }
  | { ok: false; code: 'gate_failed'; failing: string[] };

/** Postgres error from the gate trigger: `Publish gate failed: <label>; <label>` with SQLSTATE 23514. */
const gateFailure = (err: unknown): string[] | null => {
  if (typeof err !== 'object' || err === null) return null;
  const { code, message } = err as { code?: unknown; message?: unknown };
  if (code !== '23514' || typeof message !== 'string' || !message.startsWith('Publish gate failed: ')) return null;
  return message.slice('Publish gate failed: '.length).split('; ');
};

/** Thrown inside the transaction to roll it back when the gate refuses; never leaves this module. */
class GateRefused extends Error {
  constructor(readonly failing: string[]) {
    super('gate refused');
  }
}

/**
 * Moves one product, in the caller's transaction: locks the row, checks the role and the skip rule, updates the status
 * (the gate trigger runs here), logs the move and writes one audit row. Any refusal writes nothing.
 */
export const moveStage = async (trx: Transaction<DB>, staff: Staff, input: MoveInput): Promise<MoveResult> => {
  const product = await trx.selectFrom('product').select(['status', 'suspended_reason']).where('id', '=', input.productId).forUpdate().executeTakeFirst();
  if (!product) return { ok: false, code: 'not_found' };
  const from = product.status;
  const { to } = input;
  if (!roleAtLeast(staff.role, roleForMove(from, to))) return { ok: false, code: 'forbidden' };
  if (from === to) return { ok: false, code: 'same_stage' };
  const reason = input.reason.trim();
  const skipping = isSkip(from, to);
  if (skipping && !reason) return { ok: false, code: 'skip_reason_required' };
  const suspendedReason = to === 'suspended' ? reason || DEFAULT_SUSPEND_REASON : null;

  try {
    await trx.updateTable('product').set({ status: to, suspended_reason: suspendedReason }).where('id', '=', input.productId).execute();
  } catch (err) {
    const failing = gateFailure(err);
    if (failing) throw new GateRefused(failing);
    throw err;
  }
  await trx
    .insertInto('product_status_log')
    .values({
      product_id: input.productId,
      from_status: from,
      to_status: to,
      actor_id: staff.userId,
      skipped_reason: skipping ? reason : null,
      reason: suspendedReason ?? (reason || null)
    })
    .execute();
  await writeAudit(trx, {
    actorId: staff.userId,
    action: 'product.stage',
    entity: 'product',
    entityId: input.productId,
    before: { status: from },
    after: { status: to, skipped: skipping }
  });
  return { ok: true, from, to };
};

/** Runs moveStage in its own transaction. A gate refusal rolls the transaction back and is returned, not thrown. */
export const moveStageInTransaction = async (db: Db, staff: Staff, input: MoveInput): Promise<MoveResult> => {
  try {
    return await db.transaction().execute((trx) => moveStage(trx, staff, input));
  } catch (err) {
    if (err instanceof GateRefused) return { ok: false, code: 'gate_failed', failing: err.failing };
    throw err;
  }
};
