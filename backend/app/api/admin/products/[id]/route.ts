// PUT /api/admin/products/:id (plans/m2-plan.md 3.1, task M2-T06a): save the product editor's details form (fields,
// interests, occasions). requireStaff runs first; curators may edit (plan 2.3). The changes and one audit row are one
// transaction, and a save that changes nothing writes nothing. More than 3 interests is saved with a warning, as the
// importer does. Stage moves, publishing and unpublishing go through /api/admin/stages.

import { z } from 'zod';
import { saveDetailsInTransaction } from '@/src/admin/product';
import { requireStaff } from '@/src/auth/require-staff';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const text = (max: number) => z.string().trim().max(max);
const slugs = z.array(z.string().min(1).max(60)).max(10).refine((a) => new Set(a).size === a.length);
const months = z.int().min(0).max(216).nullable();

const BODY = z
  .strictObject({
    name: text(200).min(1),
    priceRs: z.number().positive().max(1_000_000).multipleOf(0.01),
    ageMinMonths: months,
    ageMaxMonths: months,
    category: z.string().min(1).max(60).nullable(),
    material: text(500),
    pieces: text(200),
    cleaning: text(500),
    availabilityNote: text(500),
    shortDescription: text(2000),
    personalisationNote: text(300).nullable().transform((v) => (v ? v : null)),
    giftable: z.boolean(),
    sourceUrl: text(2000).regex(/^https?:\/\/\S+$/),
    interests: slugs,
    occasions: slugs
  })
  .refine((b) => b.ageMinMonths === null || b.ageMaxMonths === null || b.ageMaxMonths > b.ageMinMonths);

const ID = z.uuid();

export const PUT = route('api/admin/products', async (req, ctx: { params: Promise<{ id: string }> }) => {
  const check = await requireStaff(req, 'curator');
  if (!check.ok) return check.response;
  const id = ID.safeParse((await ctx.params).id);
  if (!id.success) return errorResponse('not_found');
  const body = BODY.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse('bad_request');

  const result = await saveDetailsInTransaction(getRuntime().db, check.staff, id.data, body.data);
  if (!result.ok) return errorResponse(result.code);
  return json(result, { headers: { 'Cache-Control': 'no-store' } });
});
