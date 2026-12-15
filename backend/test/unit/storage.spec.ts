// storage.ts: SigV4 signing and the S3-compatible read; a round trip against a real S3 server (SeaweedFS) in CI.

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

// M2-T14 (plans/m2-plan.md 8.1): our signer against a real S3 server. CI runs SeaweedFS as a service and sets these
// variables; locally the block runs when they are set (for example against `--profile dev`'s SeaweedFS on
// 127.0.0.1:8333). On CI it must not skip quietly.
const live = {
  endpoint: process.env.S3_TEST_ENDPOINT ?? '',
  s3: {
    bucket: process.env.S3_TEST_BUCKET ?? '',
    region: 'us-east-1',
    accessKey: process.env.S3_TEST_ACCESS_KEY ?? '',
    secretKey: process.env.S3_TEST_SECRET_KEY ?? ''
  }
};

it('runs the live S3 round trip on CI', () => {
  if (process.env.CI) expect(live.endpoint, 'S3_TEST_ENDPOINT must be set on CI').not.toBe('');
});

describe.skipIf(!live.endpoint)('SigV4 round trip against a real S3 server', () => {
  const run = crypto.randomUUID();
  const store = s3ObjectStore({ endpoint: live.endpoint, s3: live.s3, fetch: globalThis.fetch });
  const signedGet = async (path: string, query: Record<string, string>, secretKey = live.s3.secretKey, at = new Date()) => {
    const url = new URL(`${live.endpoint.replace(/\/+$/, '')}${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const headers = signV4({ method: 'GET', url, headers: {}, payloadHash: 'UNSIGNED-PAYLOAD', region: live.s3.region, accessKey: live.s3.accessKey, secretKey, at });
    delete headers.host;
    const res = await fetch(url, { headers });
    return { status: res.status, body: await res.text() };
  };
  const code = (body: string) => /<Code>(\w+)<\/Code>/.exec(body)?.[1];

  it.each([`t14/${run}/plain.csv`, `t14/${run}/a b+c(1)!*'.csv`, `t14/${run}/ü-ñ ü.jpg`])('writes and reads back %s', async (key) => {
    await store.put(key, new TextEncoder().encode(`body of ${key}`), 'text/csv');
    const obj = await store.get(key);
    expect(await new Response(obj?.body).text()).toBe(`body of ${key}`);
    expect(obj?.contentLength).toBe(new TextEncoder().encode(`body of ${key}`).length);
  });

  it('answers null for a missing key', async () => {
    expect(await store.get(`t14/${run}/missing.csv`)).toBeNull();
  });

  it('signs a query string, including a value with a space and a plus, in any parameter order', async () => {
    await store.put(`t14/${run}/q x+y.csv`, new TextEncoder().encode('q'), 'text/csv');
    const all = await signedGet(`/${live.s3.bucket}`, { prefix: `t14/${run}/`, 'list-type': '2' });
    expect(all.status).toBe(200);
    expect(all.body).toContain('plain.csv');
    const one = await signedGet(`/${live.s3.bucket}`, { 'max-keys': '5', 'list-type': '2', prefix: `t14/${run}/q x+y` });
    expect([one.status, /<KeyCount>(\d+)<\/KeyCount>/.exec(one.body)?.[1]]).toEqual([200, '1']);
  });

  it('is refused with a wrong secret, a stale date, or a body that does not match the signed hash', async () => {
    const wrong = await signedGet(`/${live.s3.bucket}`, { 'list-type': '2' }, 'not-the-secret');
    expect([wrong.status, code(wrong.body)]).toEqual([403, 'SignatureDoesNotMatch']);
    const stale = await signedGet(`/${live.s3.bucket}`, { 'list-type': '2' }, live.s3.secretKey, new Date(Date.now() - 20 * 60_000));
    expect([stale.status, code(stale.body)]).toEqual([403, 'RequestTimeTooSkewed']);

    const url = new URL(`${live.endpoint.replace(/\/+$/, '')}/${live.s3.bucket}/t14/${run}/tampered.csv`);
    const hash = createHash('sha256').update('signed body').digest('hex');
    const headers = signV4({ method: 'PUT', url, headers: { 'content-type': 'text/csv' }, payloadHash: hash, region: live.s3.region, accessKey: live.s3.accessKey, secretKey: live.s3.secretKey, at: new Date() });
    delete headers.host;
    const res = await fetch(url, { method: 'PUT', headers, body: 'other body' });
    expect([res.status, code(await res.text())]).toEqual([400, 'XAmzContentSHA256Mismatch']);
    expect(await store.get(`t14/${run}/tampered.csv`)).toBeNull();
  });
});
