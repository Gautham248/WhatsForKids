// egress.ts: hard constraint 9. A fetch to a host outside providers.ts throws before any connection.

import { describe, expect, it, vi } from 'vitest';
import { allowedTargets, checkEgress, createEgressFetch, EgressBlockedError } from '@/src/egress';

const devTargets = allowedTargets({ env: 'dev', s3Endpoint: 'http://localhost:9000' });
const prodTargets = allowedTargets({ env: 'production', s3Endpoint: 'https://objects.provider-chosen-later.invalid' });

describe('egress allowlist', () => {
  it.each([
    'https://evil.example/steal',
    'https://api.anthropic.com.evil.example/v1/messages',
    'https://evil.example/https://api.anthropic.com',
    'http://api.anthropic.com/v1/messages',
    'https://api.anthropic.com:8443/v1/messages',
    'https://user:pass@api.anthropic.com/v1/messages',
    'https://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    '/relative/path'
  ])('blocks %s', (url) => {
    expect(() => checkEgress(prodTargets, url)).toThrow(EgressBlockedError);
  });

  it.each(['https://api.anthropic.com/v1/messages', 'https://API.ANTHROPIC.COM/v1/messages', 'https://api.cloudflare.com/client/v4/zones'])(
    'allows %s',
    (url) => {
      expect(checkEgress(prodTargets, url).hostname).toBe(new URL(url).hostname);
    }
  );

  it('allows the configured object storage host, over http only outside production', () => {
    expect(checkEgress(devTargets, 'http://localhost:9000/bucket/key').port).toBe('9000');
    expect(() => checkEgress(devTargets, 'http://localhost:9001/bucket/key')).toThrow(EgressBlockedError);
    expect(checkEgress(prodTargets, 'https://objects.provider-chosen-later.invalid/b/k').protocol).toBe('https:');
    expect(() => checkEgress(prodTargets, 'http://objects.provider-chosen-later.invalid/b/k')).toThrow(EgressBlockedError);
    expect(() => checkEgress(allowedTargets({ env: 'dev', s3Endpoint: undefined }), 'http://localhost:9000/b')).toThrow(EgressBlockedError);
  });

  it('never calls fetch for a blocked host, and refuses redirects for an allowed one', async () => {
    const fake = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('ok'));
    const egress = createEgressFetch(prodTargets, fake);
    await expect(egress('https://evil.example/x')).rejects.toThrow(EgressBlockedError);
    expect(fake).not.toHaveBeenCalled();
    await egress('https://api.anthropic.com/v1/messages', { method: 'POST', redirect: 'follow' });
    expect(fake).toHaveBeenCalledTimes(1);
    expect(fake.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', redirect: 'error' });
  });
});
