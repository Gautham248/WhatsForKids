// POST /api/admin/stages (plans/m2-plan.md 3.1, task M2-T05): move one product to another stage. requireStaff runs
// first (curator is the floor; publishing and unpublishing need an approver, checked once the product's stage is
// known). The move, its product_status_log row and its audit row are one transaction. A failing publish is refused
// by the SQL gate trigger; the response lists the trigger's failing checks, and nothing is written.

import { z } from 'zod';
import { moveStageInTransaction, STAGE_STATUSES } from '@/src/admin/stages';
import { requireStaff } from '@/src/auth/require-staff';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const BODY = z.strictObject({
  productId: z.uuid(),
  to: z.enum(STAGE_STATUSES),
  reason: z.string().max(500).optional()
});

export const POST = route('api/admin/stages', async (req) => {
  const check = await requireStaff(req, 'curator');
  if (!check.ok) return check.response;
  const body = BODY.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse('bad_request');

  const result = await moveStageInTransaction(getRuntime().db, check.staff, { ...body.data, reason: body.data.reason ?? '' });
  if (!result.ok) return errorResponse(result.code, result.code === 'gate_failed' ? { detail: result.failing } : {});
  return json({ ok: true, from: result.from, to: result.to }, { headers: { 'Cache-Control': 'no-store' } });
});
