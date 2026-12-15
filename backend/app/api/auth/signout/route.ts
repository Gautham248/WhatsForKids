// POST /api/auth/signout (plan 2.2, from M2-T04; needs no Google). It is POST only and passes the same Origin and JSON
// checks as every admin write, so another site cannot sign staff out. It revokes the session (revoked_at), so the
// token is refused from then on even if a copy of the cookie survives. The revoke and its audit row are written in one
// transaction. With no session, or one already revoked, it changes nothing in the database and still clears the cookie.

import { sql } from 'kysely';
import { writeAudit } from '@/src/audit';
import { checkWriteRequest } from '@/src/auth/require-staff';
import { clearStaffCookie, sessionIdOf, staffTokenFrom } from '@/src/auth/staff-session';
import { errorResponse, json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

const NAME = 'api/auth/signout';

export const GET = route(NAME, async () => errorResponse('method_not_allowed', { allow: 'POST' }));

export const POST = route(NAME, async (req) => {
  const { db, config } = getRuntime();
  const badWrite = checkWriteRequest(req, config.publicOrigin);
  if (badWrite) return badWrite;
  const token = staffTokenFrom(req);
  if (token !== null) {
    await db.transaction().execute(async (trx) => {
      const revoked = await trx
        .updateTable('staff_session')
        .set({ revoked_at: sql`now()` })
        .where('id', '=', sessionIdOf(token))
        .where('revoked_at', 'is', null)
        .returning('user_id')
        .executeTakeFirst();
      if (!revoked) return;
      await writeAudit(trx, { actorId: revoked.user_id, action: 'staff.sign_out', entity: 'app_user', entityId: revoked.user_id });
    });
  }
  return json({ ok: true }, { headers: { 'Set-Cookie': clearStaffCookie(), 'Cache-Control': 'no-store' } });
});
