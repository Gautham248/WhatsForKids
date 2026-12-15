// CDN purge (plan 6.9): product ids from cdn_purge_outbox become the URLs the CDN may hold for them, cleared through
// Cloudflare's purge-by-URL API, 30 URLs per call (the API's limit per request on most plans).

import { z } from 'zod';
import type { EgressFetch } from './egress';

export const PURGE_BATCH = 30;
export type CdnPurger = { purge: (urls: readonly string[]) => Promise<void> };

const cloudflareAnswer = z.object({ success: z.boolean() });

export const cloudflarePurger = ({ zoneId, token, fetch }: { zoneId: string; token: string; fetch: EgressFetch }): CdnPurger => ({
  purge: async (urls) => {
    if (urls.length > PURGE_BATCH) throw new Error('too many URLs for one purge call');
    const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ files: urls })
    });
    const answer = cloudflareAnswer.safeParse(await res.json().catch(() => null));
    if (!res.ok || !answer.success || !answer.data.success) throw new Error(`cloudflare purge answered ${res.status}`);
  }
});

/** The cached URLs of a product: its page and its current photo (plan 6.9 table). */
export const productUrls = (origin: string, productId: string, photoAssetId: string | null): string[] =>
  [`${origin}/api/products/${productId}`, ...(photoAssetId ? [`${origin}/img/${photoAssetId}`] : [])];
