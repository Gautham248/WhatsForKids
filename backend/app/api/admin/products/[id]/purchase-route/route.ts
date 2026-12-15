// PUT /api/admin/products/:id/purchase-route (plans/m2-plan.md 3.1, task M2-T06a): create or update the product's
// purchase route and commercial disclosure. requireStaff runs first; curators may edit (plan 2.3). The route row and
// one audit row are one transaction. The URL is typed by staff and stored; /out builds the destination on the server
// and the admin never fetches it (plan 3.2).

import { z } from 'zod';
import { saveRoute } from '@/src/admin/product';
import { requireStaff } from '@/src/auth/require-staff';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const BODY = z.strictObject({
  kind: z.enum(['affiliate', 'referral', 'direct', 'none']),
  status: z.enum(['active', 'inactive']),
  url: z.string().trim().max(2000).regex(/^https?:\/\/\S+$/),
  disclosure: z.string().trim().min(1).max(1000)
});

const ID = z.uuid();

export const PUT = route('api/admin/products/purchase-route', async (req, ctx: { params: Promise<{ id: string }> }) => {
  const check = await requireStaff(req, 'curator');
  if (!check.ok) return check.response;
  const id = ID.safeParse((await ctx.params).id);
  if (!id.success) return errorResponse('not_found');
  const body = BODY.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse('bad_request');

  const result = await saveRoute(getRuntime().db, check.staff, id.data, body.data);
  if (!result.ok) return errorResponse(result.code);
  return json(result, { headers: { 'Cache-Control': 'no-store' } });
});
