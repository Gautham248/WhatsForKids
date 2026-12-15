// Session and device cookies and the hashed identifiers behind the caps (plan 6.2 step 2, PD17).
// - wfk_sid: random 128-bit session id, 30 days. Stored as session.id (used only for caps).
// - wfk_dev: random 128-bit device id, 1 year. Only HMAC-SHA256(DEVICE_HASH_KEY, wfk_dev) is ever stored.
// - ip_hash: HMAC-SHA256(daily salt, client IP); the salt is HMAC(IP_HASH_KEY, IST day), so hashes from different
//   days cannot be linked. The client IP is CF-Connecting-IP (Caddy accepts traffic from Cloudflare only).
// No fingerprinting: nothing else about the browser is read.

import { createHmac, randomBytes } from 'node:crypto';
import type { Db } from './db/client';

export const SESSION_COOKIE = 'wfk_sid';
export const DEVICE_COOKIE = 'wfk_dev';
const SESSION_MAX_AGE_S = 30 * 86_400;
const DEVICE_MAX_AGE_S = 365 * 86_400;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const NO_CLIENT_IP = 'no-client-ip';

export const newToken = () => randomBytes(16).toString('base64url');

export const parseCookies = (header: string | null): Map<string, string> => {
  const out = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return out;
};

const cookie = (name: string, value: string, maxAgeS: number) =>
  `${name}=${value}; Path=/; Max-Age=${maxAgeS}; HttpOnly; Secure; SameSite=Lax`;

const hmac = (key: string, value: string) => createHmac('sha256', key).update(value).digest('base64url');

export const deviceHashOf = (deviceHashKey: string, deviceId: string) => hmac(deviceHashKey, deviceId);
export const ipHashOf = (ipHashKey: string, day: string, ip: string) => hmac(hmac(ipHashKey, `ip-salt:${day}`), ip);

export type Identity = {
  sessionId: string;
  deviceHash: string;
  ipHash: string;
  /** Set-Cookie values to add to the response (only for cookies that were missing or malformed). */
  setCookies: string[];
};

/** Reads (or issues) the session and device cookies and hashes the device and IP for `day` (IST). */
export const identify = (req: Request, keys: { deviceHashKey: string; ipHashKey: string }, day: string): Identity => {
  const jar = parseCookies(req.headers.get('cookie'));
  const setCookies: string[] = [];
  const existing = (name: string, maxAgeS: number) => {
    const value = jar.get(name);
    if (value && TOKEN.test(value)) return value;
    const fresh = newToken();
    setCookies.push(cookie(name, fresh, maxAgeS));
    return fresh;
  };
  const sessionId = existing(SESSION_COOKIE, SESSION_MAX_AGE_S);
  const deviceId = existing(DEVICE_COOKIE, DEVICE_MAX_AGE_S);
  const ip = req.headers.get('cf-connecting-ip')?.trim() || NO_CLIENT_IP;
  return { sessionId, deviceHash: deviceHashOf(keys.deviceHashKey, deviceId), ipHash: ipHashOf(keys.ipHashKey, day, ip), setCookies };
};

/** Creates the session row on first use. An existing row is left as it is. */
export const ensureSession = async (db: Db, id: Pick<Identity, 'sessionId' | 'deviceHash' | 'ipHash'>) => {
  await db
    .insertInto('session')
    .values({ id: id.sessionId, ip_hash: id.ipHash, device_hash: id.deviceHash })
    .onConflict((oc) => oc.column('id').doNothing())
    .execute();
};
