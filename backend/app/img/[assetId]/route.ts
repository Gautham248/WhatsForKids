// GET /img/:assetId (plan 6.3, PD12): a product photo, only if the asset is the photo of a product visible now.
// Evidence documents and authorisation letters are never served here. Cached by the CDN for a day.

import { sql } from 'kysely';
import { z } from 'zod';
import { errorResponse, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const assetId = z.uuid();
const IMAGE_MIME = /^image\/(jpeg|png|webp|avif|gif)$/;

export const GET = route('img', async (_req, ctx: { params: Promise<{ assetId: string }> }) => {
  const { assetId: id } = await ctx.params;
  if (!assetId.safeParse(id).success) return errorResponse('not_found');
  const { db, objects, clock } = getRuntime();
  const { rows } = await sql<{ storage_key: string; mime: string }>`
    SELECT a.storage_key, a.mime FROM asset a
    WHERE a.id = ${id}::uuid AND a.kind = 'photo'
      AND EXISTS (SELECT 1 FROM product_visible_at(${clock.now().toISOString()}::timestamptz) p
                  WHERE p.photo_asset_id = a.id)`.execute(db);
  const asset = rows[0];
  if (!asset || !IMAGE_MIME.test(asset.mime)) return errorResponse('not_found');
  if (!objects) return errorResponse('unavailable');
  const object = await objects.get(asset.storage_key);
  if (!object) return errorResponse('not_found');
  const headers: Record<string, string> = { 'Content-Type': asset.mime, 'Cache-Control': 'public, s-maxage=86400' };
  if (object.contentLength !== null) headers['Content-Length'] = String(object.contentLength);
  return new Response(object.body, { status: 200, headers });
});
