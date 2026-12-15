// The one check every admin route handler makes before anything else (plan 2.3, 2.4). It reads the session, the
// user and the user's current allowlist role in one statement, which also records the request for the idle timeout.
// Removing someone from the allowlist therefore ends their sessions at once, and a role change applies to their next
// request. Page layouts may check too, but only to choose what to show: this is the authority.

import { sql } from 'kysely';
import type { Db } from '../db/client';
import { errorResponse } from '../http';
import { getRuntime } from '../runtime';
import { sessionIdOf, staffTokenFrom } from './staff-session';

export const STAFF_ROLES = ['curator', 'approver', 'owner'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
const RANK: Record<StaffRole, number> = { curator: 1, approver: 2, owner: 3 };
export const roleAtLeast = (have: StaffRole, need: StaffRole) => RANK[have] >= RANK[need];

export type Staff = { userId: string; email: string; role: StaffRole; sessionId: Buffer };
export type StaffCheck = { ok: true; staff: Staff } | { ok: false; response: Response };

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Plan 2.4: a state-changing request is accepted only from the site's own origin and with a JSON body. With no
 * PUBLIC_ORIGIN configured (possible in dev and ci only), every such request is refused.
 */
export const checkWriteRequest = (req: Request, publicOrigin: string | undefined): Response | null => {
  if (SAFE_METHODS.has(req.method)) return null;
  if (publicOrigin === undefined || req.headers.get('origin') !== publicOrigin) return errorResponse('cross_site');
  const type = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') return errorResponse('unsupported_media_type');
  return null;
};

/** The signed-in staff member for a token, or null if the session is missing, revoked, expired, idle or off the allowlist. */
export const staffForToken = async (db: Db, token: string): Promise<Staff | null> => {
  const sessionId = sessionIdOf(token);
  const { rows } = await sql<{ user_id: string; email: string; role: StaffRole }>`
    UPDATE staff_session s SET last_seen_at = now()
    FROM app_user u, staff_allowlist a, ops_setting o
    WHERE s.id = ${sessionId}
      AND u.id = s.user_id AND u.deleted_at IS NULL
      AND a.email_lower = lower(u.email)
      AND s.revoked_at IS NULL
      AND s.expires_at > now()
      AND s.last_seen_at > now() - make_interval(mins => o.staff_idle_minutes)
    RETURNING u.id AS user_id, u.email, a.role`.execute(db);
  const row = rows[0];
  return row ? { userId: row.user_id, email: row.email, role: row.role, sessionId } : null;
};

/** Refuses the request unless it is a valid write (if it is one) from a signed-in staff member with at least `role`. */
export const requireStaff = async (req: Request, role: StaffRole): Promise<StaffCheck> => {
  const { db, config } = getRuntime();
  const badWrite = checkWriteRequest(req, config.publicOrigin);
  if (badWrite) return { ok: false, response: badWrite };
  const token = staffTokenFrom(req);
  if (token === null) return { ok: false, response: errorResponse('unauthorized') };
  const staff = await staffForToken(db, token);
  if (!staff) return { ok: false, response: errorResponse('unauthorized') };
  if (!roleAtLeast(staff.role, role)) return { ok: false, response: errorResponse('forbidden') };
  return { ok: true, staff };
};
