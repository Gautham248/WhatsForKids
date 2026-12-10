// session.ts: cookies and hashed identifiers (plan 6.2 step 2, PD17).

import { describe, expect, it } from 'vitest';
import { DEVICE_COOKIE, deviceHashOf, identify, ipHashOf, parseCookies, SESSION_COOKIE } from '@/src/session';

const KEYS = { deviceHashKey: 'd'.repeat(40), ipHashKey: 'i'.repeat(40) };
const SID = 'AAAAAAAAAAAAAAAAAAAAAA';
const DEV = 'BBBBBBBBBBBBBBBBBBBBBB';
const req = (headers: Record<string, string>) => new Request('http://localhost/api/chat/turn', { headers });

describe('identify', () => {
  it('issues both cookies when missing, HttpOnly, Secure, SameSite=Lax', () => {
    const id = identify(req({}), KEYS, '2099-06-01');
    expect(id.setCookies).toHaveLength(2);
    expect(id.setCookies[0]).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{22}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$`));
    expect(id.setCookies[1]).toMatch(new RegExp(`^${DEVICE_COOKIE}=[A-Za-z0-9_-]{22}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax$`));
    expect(id.sessionId).toBe(parseCookies(id.setCookies[0]?.split(';')[0] ?? '').get(SESSION_COOKIE));
  });

  it('keeps valid cookies and replaces malformed ones', () => {
    const kept = identify(req({ cookie: `${SESSION_COOKIE}=${SID}; ${DEVICE_COOKIE}=${DEV}` }), KEYS, '2099-06-01');
    expect(kept).toMatchObject({ sessionId: SID, setCookies: [] });
    const bad = identify(req({ cookie: `${SESSION_COOKIE}=my-daughter-Aisha; ${DEVICE_COOKIE}=${DEV}` }), KEYS, '2099-06-01');
    expect(bad.sessionId).not.toBe('my-daughter-Aisha');
    expect(bad.setCookies).toHaveLength(1);
  });

  it('stores only hashes: the device id and IP never appear in the identity', () => {
    const id = identify(req({ cookie: `${DEVICE_COOKIE}=${DEV}`, 'cf-connecting-ip': '203.0.113.7' }), KEYS, '2099-06-01');
    expect(JSON.stringify({ ...id, setCookies: [] })).not.toContain(DEV);
    expect(JSON.stringify(id)).not.toContain('203.0.113.7');
    expect(id.deviceHash).toBe(deviceHashOf(KEYS.deviceHashKey, DEV));
  });

  it('links a device across days but not an IP', () => {
    const on = (day: string) => identify(req({ cookie: `${DEVICE_COOKIE}=${DEV}`, 'cf-connecting-ip': '203.0.113.7' }), KEYS, day);
    expect(on('2099-06-01').deviceHash).toBe(on('2099-06-02').deviceHash);
    expect(on('2099-06-01').ipHash).not.toBe(on('2099-06-02').ipHash);
    expect(ipHashOf(KEYS.ipHashKey, '2099-06-01', '203.0.113.7')).not.toBe(ipHashOf(KEYS.ipHashKey, '2099-06-01', '203.0.113.8'));
    expect(deviceHashOf('x'.repeat(40), DEV)).not.toBe(deviceHashOf(KEYS.deviceHashKey, DEV));
  });
});
