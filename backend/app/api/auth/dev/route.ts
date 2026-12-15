// POST /api/auth/dev (plan 2.7): signs in an allowlisted email without Google, so admin work can go ahead before the
// OAuth client exists. Two guards: config refuses WFK_DEV_SIGNIN=1 in staging and production (the process does not
// start), and this handler answers the plain not_found response, with no cookie and no session row, whenever it is
// not both dev/ci and switched on.

import { sql } from 'kysely';
import { z } from 'zod';
import { writeAudit } from '@/src/audit';
import { checkWriteRequest } from '@/src/auth/require-staff';
import { startStaffSession } from '@/src/auth/staff-session';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const NAME = 'api/auth/dev';
const DEV_ENVS: ReadonlySet<string> = new Set(['dev', 'ci']);
const isOn = () => {
  const { config } = getRuntime();
  return config.devSignIn && DEV_ENVS.has(config.env);
};
const BODY = z.strictObject({ email: z.string().trim().toLowerCase().min(3).max(254) });

export const GET = route(NAME, async () => (isOn() ? errorResponse('method_not_allowed', { allow: 'POST' }) : errorResponse('not_found')));

export const POST = route(NAME, async (req) => {
  if (!isOn()) return errorResponse('not_found');
  const { db, config } = getRuntime();
  const badWrite = checkWriteRequest(req, config.publicOrigin);
  if (badWrite) return badWrite;
  const body = BODY.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse('bad_request');
  const email = body.data.email;

  const signedIn = await db.transaction().execute(async (trx) => {
    const listed = await trx.selectFrom('staff_allowlist').select('role').where('email_lower', '=', email).executeTakeFirst();
    if (!listed) return null;
    const existing = await trx
      .selectFrom('app_user')
      .select('id')
      .where(sql<string>`lower(email)`, '=', email)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    // A dev user has no Google subject; 'dev:' marks it (google_sub is required and unique).
    const userId =
      existing?.id ??
      (await trx.insertInto('app_user').values({ google_sub: `dev:${email}`, email, role: listed.role }).returning('id').executeTakeFirstOrThrow()).id;
    const session = await startStaffSession(trx, userId);
    await writeAudit(trx, { actorId: userId, action: 'staff.sign_in', entity: 'app_user', entityId: userId, after: { method: 'dev' } });
    return { role: listed.role, setCookie: session.setCookie };
  });
  if (!signedIn) return errorResponse('forbidden');
  return json({ ok: true, role: signedIn.role }, { headers: { 'Set-Cookie': signedIn.setCookie, 'Cache-Control': 'no-store' } });
});
