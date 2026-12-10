// GET /api/products/:id (plan 6.3): the product page, or 404 when the product is not visible now. Cached by the
// CDN for 5 minutes; the purge outbox clears it when the product changes. A 404 is never cached.

import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

export const GET = route('api/products', async (_req, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const { products, clock } = getRuntime();
  const page = await products.page(id, clock.now());
  if (!page) return errorResponse('not_found');
  return json(page, { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=60' } });
});
