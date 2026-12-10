// GET /api/health (plan 6.8): { ok, db, version }. Checks the database with SELECT 1. Never cached. Used by Caddy
// and the uptime monitor; 503 when the database does not answer.

import { sql } from 'kysely';
import { json, route } from '@/src/http';
import { log } from '@/src/log';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const HEALTH_TIMEOUT_MS = 2_000;

const dbAnswers = async () => {
  const { db } = getRuntime();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('health check timed out')), HEALTH_TIMEOUT_MS);
  });
  try {
    await Promise.race([sql`SELECT 1`.execute(db), timeout]);
    return true;
  } catch (err) {
    log.error('api/health', 'db_check_failed', err);
    return false;
  } finally {
    clearTimeout(timer);
  }
};

export const GET = route('api/health', async () => {
  const up = await dbAnswers();
  return json(
    { ok: up, db: up ? 'up' : 'down', version: getRuntime().config.appVersion },
    { status: up ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
});
