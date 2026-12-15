// PUT /api/admin/products/:id/profile (plans/m2-plan.md 3.1, task M2-T06b): save the editorial profile draft.
// requireStaff runs first; curators may write drafts (plan 2.3). Approving a version is M2-T08. The answer carries the
// claims the draft's text asserts and which lack current evidence (the edit-time warning, plan 3.2).

import { z } from 'zod';
import { saveProfileDraft } from '@/src/admin/copy';
import { requireStaff } from '@/src/auth/require-staff';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const line = (max: number) => z.string().trim().max(max);
const BODY = z.strictObject({
  intro: line(600),
  whyPicked: line(600),
  points: z.array(z.strictObject({ title: line(80), body: line(400) })).max(3),
  playIdeas: z.array(z.strictObject({ title: line(80), prompt: line(400) })).max(3),
  playSource: z.enum(['product', 'type']),
  bestForBand: z.string().min(1).max(20).nullable()
});
const ID = z.uuid();

export const PUT = route('api/admin/products/profile', async (req, ctx: { params: Promise<{ id: string }> }) => {
  const check = await requireStaff(req, 'curator');
  if (!check.ok) return check.response;
  const id = ID.safeParse((await ctx.params).id);
  if (!id.success) return errorResponse('not_found');
  const body = BODY.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse('bad_request');

  const result = await saveProfileDraft(getRuntime().db, check.staff, id.data, body.data);
  if (!result.ok) return errorResponse(result.code);
  return json(result, { headers: { 'Cache-Control': 'no-store' } });
});
