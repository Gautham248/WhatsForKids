// POST /api/chat/turn (plan 6.2). The work is in src/turn/handle.ts.

import { route } from '@/src/http';
import { getRuntime } from '@/src/runtime';
import { handleTurn } from '@/src/turn/handle';

export const dynamic = 'force-dynamic';

export const POST = route('api/chat/turn', async (req) => {
  const runtime = getRuntime();
  return handleTurn(req, runtime, runtime.clock.now());
});
