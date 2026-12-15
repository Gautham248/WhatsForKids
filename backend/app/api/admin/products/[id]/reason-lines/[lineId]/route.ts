// PUT and DELETE /api/admin/products/:id/reason-lines/:lineId (plans/m2-plan.md 3.1, task M2-T06b): edit or delete a
// draft reason line. requireStaff runs first; curators may (plan 2.3). An approved line is refused with 409: changing
// approved copy belongs with approvals (M2-T08).

import { z } from 'zod';
import { deleteLine, editLine } from '@/src/admin/copy';
import { requireStaff } from '@/src/auth/require-staff';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';
import { LINE_BODY } from '../line-body';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; lineId: string }> };
const IDS = z.object({ id: z.uuid(), lineId: z.uuid() });

export const PUT = route('api/admin/products/reason-lines/line', async (req, ctx: Ctx) => {
  const check = await requireStaff(req, 'curator');
  if (!check.ok) return check.response;
  const ids = IDS.safeParse(await ctx.params);
  if (!ids.success) return errorResponse('not_found');
  const body = LINE_BODY.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse('bad_request');

  const result = await editLine(getRuntime().db, check.staff, ids.data.id, ids.data.lineId, body.data);
  if (!result.ok) return errorResponse(result.code);
  return json(result, { headers: { 'Cache-Control': 'no-store' } });
});

export const DELETE = route('api/admin/products/reason-lines/line', async (req, ctx: Ctx) => {
  const check = await requireStaff(req, 'curator');
  if (!check.ok) return check.response;
  const ids = IDS.safeParse(await ctx.params);
  if (!ids.success) return errorResponse('not_found');

  const result = await deleteLine(getRuntime().db, check.staff, ids.data.id, ids.data.lineId);
  if (!result.ok) return errorResponse(result.code);
  return json(result, { headers: { 'Cache-Control': 'no-store' } });
});
