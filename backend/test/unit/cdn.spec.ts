// cdn.ts: the Cloudflare purge-by-URL call and the URLs of a product.

import { describe, expect, it } from 'vitest';
import { cloudflarePurger, productUrls } from '@/src/cdn';

const ZONE = '0123456789abcdef0123456789abcdef';
const withAnswer = (status: number, body: unknown) => {
  const sent: { url: string; init: RequestInit | undefined }[] = [];
  const purger = cloudflarePurger({
    zoneId: ZONE,
    token: 'cf-token-SECRET',
    fetch: async (url, init) => {
      sent.push({ url: String(url), init });
      return new Response(JSON.stringify(body), { status });
    }
  });
  return { purger, sent };
};

describe('cloudflarePurger', () => {
  it('posts the URLs to the zone purge endpoint with the token', async () => {
    const { purger, sent } = withAnswer(200, { success: true, errors: [], result: { id: 'x' } });
    await purger.purge(['https://wfk.in/api/products/1']);
    expect(sent[0]?.url).toBe(`https://api.cloudflare.com/client/v4/zones/${ZONE}/purge_cache`);
    expect(sent[0]?.init?.method).toBe('POST');
    expect((sent[0]?.init?.headers as Record<string, string>).authorization).toBe('Bearer cf-token-SECRET');
    expect(JSON.parse(String(sent[0]?.init?.body))).toEqual({ files: ['https://wfk.in/api/products/1'] });
  });

  it.each([
    [500, { success: false }],
    [200, { success: false, errors: [{ code: 1 }] }],
    [200, 'not json']
  ])('throws on status %s with %j, without the token in the message', async (status, body) => {
    const { purger } = withAnswer(status, body);
    const err = await purger.purge(['https://wfk.in/x']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).not.toContain('SECRET');
  });

  it('refuses more than 30 URLs in one call', async () => {
    const { purger, sent } = withAnswer(200, { success: true });
    await expect(purger.purge(Array.from({ length: 31 }, (_, i) => `https://wfk.in/${i}`))).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});

describe('productUrls', () => {
  it('names the page and, when there is one, the photo', () => {
    expect(productUrls('https://wfk.in', 'p1', 'a1')).toEqual(['https://wfk.in/api/products/p1', 'https://wfk.in/img/a1']);
    expect(productUrls('https://wfk.in', 'p1', null)).toEqual(['https://wfk.in/api/products/p1']);
  });
});
