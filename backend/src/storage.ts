// Object storage (plan 10.6: S3-compatible, provider chosen by the client, Q9). Reads serve product photos and
// uploaded CSV files; writes store CSV uploads (imports/<uuid>.csv). Requests are signed with AWS Signature Version 4 and sent through the egress fetch, so storage is
// reached only at the configured endpoint. Path-style URLs (<endpoint>/<bucket>/<key>) work with SeaweedFS (dev and CI;
// checked against a real server in storage.spec.ts) and most S3-compatible providers.

import { createHash, createHmac } from 'node:crypto';
import type { Config } from './config';
import type { EgressFetch } from './egress';

export type StoredObject = { body: ReadableStream<Uint8Array>; contentLength: number | null };
export type ObjectStore = {
  get: (key: string) => Promise<StoredObject | null>;
  /** The bytes must not be backed by a SharedArrayBuffer (fetch's BodyInit); file reads and uploads never are. */
  put: (key: string, body: Uint8Array<ArrayBuffer>, contentType: string) => Promise<void>;
};

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s).digest();

/** RFC 3986 encoding of one path segment, as SigV4 requires. */
const encodeSegment = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export type SignInput = {
  method: 'GET' | 'PUT';
  url: URL;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKey: string;
  secretKey: string;
  at: Date;
};

/** The SigV4 headers for a request (Authorization, x-amz-date, x-amz-content-sha256). */
export const signV4 = ({ method, url, headers, payloadHash, region, accessKey, secretKey, at }: SignInput): Record<string, string> => {
  const amzDate = at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const date = amzDate.slice(0, 8);
  const all: Record<string, string> = { ...headers, host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(all)
    .map((h) => h.toLowerCase())
    .sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')]));
  const query = [...url.searchParams]
    .map(([k, v]) => `${encodeSegment(k)}=${encodeSegment(v)}`)
    .sort()
    .join('&');
  const canonical = [method, url.pathname, query, names.map((n) => `${n}:${lower[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${date}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, date), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    ...all,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
  };
};

export const s3ObjectStore = ({
  endpoint,
  s3,
  fetch,
  now = () => new Date()
}: {
  endpoint: string;
  s3: NonNullable<Config['s3']>;
  fetch: EgressFetch;
  now?: () => Date;
}): ObjectStore => {
  const urlOf = (key: string) =>
    new URL(`${endpoint.replace(/\/+$/, '')}/${encodeSegment(s3.bucket)}/${key.split('/').map(encodeSegment).join('/')}`);
  const signed = (method: SignInput['method'], url: URL, headers: Record<string, string>, payloadHash: string) => {
    const out = signV4({ method, url, headers, payloadHash, region: s3.region, accessKey: s3.accessKey, secretKey: s3.secretKey, at: now() });
    delete out.host; // fetch sets it from the URL
    return out;
  };
  return {
    get: async (key) => {
      const url = urlOf(key);
      const res = await fetch(url, { method: 'GET', headers: signed('GET', url, {}, 'UNSIGNED-PAYLOAD') });
      if (res.status === 404) return null;
      if (!res.ok || !res.body) throw new Error(`object storage answered ${res.status}`);
      const length = Number(res.headers.get('content-length'));
      return { body: res.body, contentLength: Number.isFinite(length) && length > 0 ? length : null };
    },
    put: async (key, body, contentType) => {
      const url = urlOf(key);
      const hash = createHash('sha256').update(body).digest('hex');
      const headers = signed('PUT', url, { 'content-type': contentType }, hash);
      const res = await fetch(url, { method: 'PUT', headers, body });
      if (!res.ok) throw new Error(`object storage answered ${res.status}`);
    }
  };
};
