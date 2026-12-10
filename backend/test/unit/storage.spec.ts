// storage.ts: SigV4 signing and the S3-compatible read.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { s3ObjectStore, signV4 } from '@/src/storage';

describe('signV4', () => {
  // AWS documentation, "Signature Calculations for the Authorization Header", example GET Object.
  it('reproduces the AWS GET Object example', () => {
    const headers = signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: { range: 'bytes=0-9' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      region: 'us-east-1',
      accessKey: 'AKIAIOSFODNN7EXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      at: new Date('2013-05-24T00:00:00Z')
    });
    expect(headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    );
  });
});

describe('s3ObjectStore', () => {
  const s3 = { bucket: 'wfk-assets', region: 'us-east-1', accessKey: 'AKIDEXAMPLE', secretKey: 'secret-example-key' };
  const storeWith = (respond: () => Response) => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const store = s3ObjectStore({
      endpoint: 'http://localhost:9000/',
      s3,
      now: () => new Date('2099-06-01T00:00:00Z'),
      fetch: async (url, init) => {
        seen.push({ url: String(url), headers: init?.headers as Record<string, string> });
        return respond();
      }
    });
    return { store, seen };
  };

  it('reads a key path-style with a signed request', async () => {
    const { store, seen } = storeWith(() => new Response('jpeg-bytes', { headers: { 'content-length': '10' } }));
    const obj = await store.get('photos/p 1.jpg');
    expect(obj?.contentLength).toBe(10);
    expect(await new Response(obj?.body).text()).toBe('jpeg-bytes');
    expect(seen[0]?.url).toBe('http://localhost:9000/wfk-assets/photos/p%201.jpg');
    expect(seen[0]?.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20990601\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(seen[0]?.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
  });

  it('writes with a signed PUT whose payload hash is the SHA-256 of the body', async () => {
    const { store, seen } = storeWith(() => new Response('', { status: 200 }));
    await store.put('imports/run-1.csv', new TextEncoder().encode('a,b\n'), 'text/csv');
    expect(seen[0]?.url).toBe('http://localhost:9000/wfk-assets/imports/run-1.csv');
    expect(seen[0]?.headers['x-amz-content-sha256']).toBe(createHash('sha256').update('a,b\n').digest('hex'));
    expect(seen[0]?.headers.authorization).toMatch(/SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date,/);
    await expect(storeWith(() => new Response('', { status: 500 })).store.put('k', new Uint8Array(1), 'text/csv')).rejects.toThrow('500');
  });

  it('answers null for a missing object and throws on other errors', async () => {
    expect(await storeWith(() => new Response('', { status: 404 })).store.get('x')).toBeNull();
    await expect(storeWith(() => new Response('', { status: 403 })).store.get('x')).rejects.toThrow('object storage answered 403');
  });
});
