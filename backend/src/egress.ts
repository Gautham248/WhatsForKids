// All outbound HTTP from backend code goes through egressFetch (hard constraint 9). A request to a host that is not
// in providers.ts throws before any connection is made. Redirects are refused, so an allowed host cannot forward a
// request elsewhere; credentials in the URL are refused. Plain http is allowed only for a configured object-storage
// endpoint outside production (SeaweedFS in dev and CI).

import type { Config } from './config';
import { PROVIDERS } from './providers';

export class EgressBlockedError extends Error {
  constructor(readonly host: string, reason: string) {
    super(`outbound request to ${host || '(no host)'} blocked: ${reason}`);
    this.name = 'EgressBlockedError';
  }
}

type Allowed = { host: string; port: string; protocols: readonly string[] };

/** The hosts this deployment may call: fixed provider hosts plus the configured ones. */
export const allowedTargets = (config: Pick<Config, 'env' | 's3Endpoint'>): Allowed[] =>
  PROVIDERS.flatMap((p): Allowed[] => {
    if ('hosts' in p) return p.hosts.map((host) => ({ host, port: '', protocols: ['https:'] }));
    const configured = config[p.hostFromConfig];
    if (!configured) return [];
    const url = new URL(configured);
    const protocols = config.env === 'production' ? ['https:'] : ['https:', 'http:'];
    return [{ host: url.hostname.toLowerCase(), port: url.port, protocols }];
  });

export type EgressFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Throws EgressBlockedError unless the URL targets an allowed host, port and scheme. */
export const checkEgress = (allowed: readonly Allowed[], input: string | URL): URL => {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new EgressBlockedError('', 'not an absolute URL');
  }
  const host = url.hostname.toLowerCase();
  if (url.username || url.password) throw new EgressBlockedError(host, 'credentials in the URL');
  const match = allowed.find((a) => a.host === host);
  if (!match) throw new EgressBlockedError(host, 'host is not in providers.ts');
  if (!match.protocols.includes(url.protocol)) throw new EgressBlockedError(host, `scheme ${url.protocol} not allowed`);
  if (url.port !== match.port) throw new EgressBlockedError(host, 'port not allowed');
  return url;
};

/** A fetch that only reaches allowed hosts and never follows a redirect. */
export const createEgressFetch =
  (allowed: readonly Allowed[], fetchImpl: typeof fetch = fetch): EgressFetch =>
  async (input, init) => {
    const url = checkEgress(allowed, input);
    return fetchImpl(url, { ...init, redirect: 'error' });
  };
