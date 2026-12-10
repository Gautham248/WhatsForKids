// The SSRF guard table (plan 11.6, finding F14): every row refused unless marked allowed.

import { checkAndPin, checkRedirect, isAllowedTarget, isPublicAddress } from '@wfk/core/ssrf';
import { describe, expect, it } from 'vitest';

const PUBLIC = ['93.184.215.14'];

describe('isAllowedTarget', () => {
  it.each([
    ['http://127.0.0.1/', 'loopback'],
    ['http://127.1/', 'loopback, short form'],
    ['http://localhost/', 'loopback name (resolves to 127.0.0.1)'],
    ['http://2130706433/', 'decimal IPv4'],
    ['http://0x7f000001/', 'hex IPv4'],
    ['http://0x7f.0.0.1/', 'hex octet'],
    ['http://0177.0.0.1/', 'octal IPv4'],
    ['http://0.0.0.0/', 'unspecified'],
    ['http://10.0.0.1/', 'RFC 1918'],
    ['http://172.16.0.1/', 'RFC 1918'],
    ['http://172.31.255.255/', 'RFC 1918'],
    ['http://192.168.1.1/', 'RFC 1918'],
    ['http://100.64.0.1/', 'carrier-grade NAT'],
    ['http://169.254.169.254/', 'link-local, cloud metadata'],
    ['http://[::1]/', 'IPv6 loopback'],
    ['http://[::ffff:127.0.0.1]/', 'IPv4-mapped loopback'],
    ['http://[::ffff:7f00:1]/', 'IPv4-mapped loopback, hex'],
    ['http://[fc00::1]/', 'IPv6 unique local'],
    ['http://[fe80::1]/', 'IPv6 link local'],
    ['http://brand.example@127.0.0.1/', 'userinfo trick'],
    ['http://user:pass@brand.example/', 'credentials'],
    ['file:///etc/passwd', 'scheme'],
    ['gopher://x', 'scheme'],
    ['ftp://x', 'scheme'],
    ['http://brand.example:8080/', 'port'],
    ['not a url', 'unparseable']
  ])('refuses %s (%s)', (url) => {
    const resolved = url.includes('localhost') ? ['127.0.0.1'] : PUBLIC;
    expect(isAllowedTarget(url, resolved).ok).toBe(false);
  });

  it('refuses a name that resolves to a private address, or to any private address among public ones', () => {
    expect(isAllowedTarget('http://good-brand.test/', ['10.0.0.5'])).toEqual({ ok: false, reason: 'private_address' });
    expect(isAllowedTarget('http://good-brand.test/', ['93.184.215.14', '10.0.0.5'])).toEqual({ ok: false, reason: 'private_address' });
    expect(isAllowedTarget('http://good-brand.test/', [])).toEqual({ ok: false, reason: 'unresolved' });
  });

  it('allows a public https product page, pinned to its first address', () => {
    expect(isAllowedTarget('https://brand.example/p/1', PUBLIC)).toEqual({
      ok: true,
      url: 'https://brand.example/p/1',
      host: 'brand.example',
      address: '93.184.215.14'
    });
    expect(isAllowedTarget('https://brand.example:443/p/1', PUBLIC).ok).toBe(true);
  });
});

describe('isPublicAddress', () => {
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '[2a00:1450:4001::200e]', '::ffff:8.8.8.8'])('accepts %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
  it.each(['::', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'ff02::1', '2001:db8::1', '224.0.0.1', '255.255.255.255', '198.18.0.1', 'brand.example', '1::2::3'])(
    'refuses %s',
    (ip) => {
      expect(isPublicAddress(ip)).toBe(false);
    }
  );
});

describe('checkAndPin and checkRedirect', () => {
  it('rebinding: resolves once and pins the first answer, so a later private answer is never used', async () => {
    const answers = [['93.184.215.14'], ['127.0.0.1']];
    let calls = 0;
    const resolve = async () => answers[calls++] ?? [];
    const check = await checkAndPin('https://rebind.example/p', resolve);
    expect(check).toMatchObject({ ok: true, address: '93.184.215.14' });
    expect(calls).toBe(1);
  });

  it('re-checks every redirect hop: a public page redirecting to a private host is refused', async () => {
    const resolve = async () => PUBLIC;
    expect(await checkRedirect('https://brand.example/p', 'http://127.0.0.1/admin', resolve)).toEqual({ ok: false, reason: 'private_address' });
    expect(await checkRedirect('https://brand.example/p', '//169.254.169.254/latest/meta-data', resolve)).toMatchObject({ ok: false });
    expect(await checkRedirect('https://brand.example/p', '/p/2', resolve)).toMatchObject({ ok: true, url: 'https://brand.example/p/2' });
  });
});
