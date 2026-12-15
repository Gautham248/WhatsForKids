// GET /out/:id (plan 6.7). Never cached.

import { errorResponse, route } from '@/src/http';
import { handleOut } from '@/src/out/handle';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

export const GET = route('out', async (req, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  return handleOut(req, id, getRuntime());
});

/** Any other method: 405, no event (plan 11.6). Explicit so the behaviour does not depend on the framework default. */
const notAllowed = route('out', async () => errorResponse('method_not_allowed', { allow: 'GET' }));
export const POST = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
