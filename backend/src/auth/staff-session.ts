// Staff sessions (plan 2.2). The cookie holds a random 32-byte token; the database holds only its SHA-256
// (staff_session.id), so reading the table gives nothing that works as a cookie. Lifetime and idle limits come from
// ops_setting and are compared with the database clock, never the app's.

import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '../db/client';
import { parseCookies } from '../session';

/** `__Host-`: the browser only accepts it with Secure, Path=/ and no Domain, so a subdomain cannot set or read it. */
export const STAFF_COOKIE = '__Host-wfk_staff';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax';

export const sessionIdOf = (token: string): Buffer => createHash('sha256').update(token).digest();

/** A cookie value as a staff token, or null if it is missing or malformed. */
export const staffTokenOf = (value: string | undefined): string | null => (value !== undefined && TOKEN.test(value) ? value : null);

/** The staff token from the request's cookies, or null if it is missing or malformed. */
export const staffTokenFrom = (req: Request): string | null => staffTokenOf(parseCookies(req.headers.get('cookie')).get(STAFF_COOKIE));

export const staffCookie = (token: string, maxAgeS: number) => `${STAFF_COOKIE}=${token}; Max-Age=${maxAgeS}; ${ATTRIBUTES}`;
export const clearStaffCookie = () => `${STAFF_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

export type StartedSession = { token: string; setCookie: string };

/** Starts a session for `userId` (in the caller's transaction, if given one). Lifetime: ops_setting.staff_session_hours. */
export const startStaffSession = async (db: Db, userId: string): Promise<StartedSession> => {
  const token = randomBytes(32).toString('base64url');
  const { rows } = await sql<{ max_age_s: number }>`
    INSERT INTO staff_session (id, user_id, expires_at)
    SELECT ${sessionIdOf(token)}, ${userId}::uuid, now() + make_interval(hours => o.staff_session_hours)
    FROM ops_setting o
    RETURNING extract(epoch FROM expires_at - created_at)::int AS max_age_s`.execute(db);
  const row = rows[0];
  if (!row) throw new Error('ops_setting has no row');
  return { token, setCookie: staffCookie(token, row.max_age_s) };
};
