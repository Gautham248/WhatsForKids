// Every outside service backend code may call over HTTP (hard constraint 9). egress.ts allows only these hosts, and
// test/unit/providers.spec.ts keeps this list and the "Backend egress hosts" column of providers.md equal, so a new
// dependency cannot be added in code without its row (data sent, region, retention, deletion) in providers.md.
//
// A provider the client has not chosen yet (Q9: object storage) has no fixed host: its host comes from config.

export type Provider = {
  /** The provider's name as the first word(s) of its providers.md row, before any parenthesis. */
  name: string;
  purpose: string;
} & ({ hosts: readonly string[] } | { hostFromConfig: 's3Endpoint' });

export const PROVIDERS: readonly Provider[] = [
  { name: 'Anthropic', purpose: 'reads chat messages the rules cannot', hosts: ['api.anthropic.com'] },
  { name: 'Cloudflare', purpose: 'purges cached product pages', hosts: ['api.cloudflare.com'] },
  { name: 'Object storage', purpose: 'photos, evidence, CSV uploads', hostFromConfig: 's3Endpoint' }
];
