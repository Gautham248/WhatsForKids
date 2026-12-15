// POST /api/admin/products/:id/reason-lines (plans/m2-plan.md 3.1, task M2-T06b): add a reason line as a draft.
// requireStaff runs first; curators may write drafts (plan 2.3). Approving a line is M2-T08. The answer carries the
// claims the line's text asserts and which lack current evidence (the edit-time warning, plan 3.2).

import { z } from 'zod';
import { addLine } from '@/src/admin/copy';
import { requireStaff } from '@/src/auth/require-staff';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';
import { LINE_BODY } from './line-body';

export const dynamic = 'force-dynamic';

const ID = z.uuid();

export const POST = route('api/admin/products/reason-lines', async (req, ctx: { params: Promise<{ id: string }> }) => {
  const check = await requireStaff(req, 'curator');
  if (!check.ok) return check.response;
  const id = ID.safeParse((await ctx.params).id);
  if (!id.success) return errorResponse('not_found');
  const body = LINE_BODY.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse('bad_request');

  const result = await addLine(getRuntime().db, check.staff, id.data, body.data);
  if (!result.ok) return errorResponse(result.code);
  return json(result, { status: 201, headers: { 'Cache-Control': 'no-store' } });
});
