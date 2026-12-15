// The per-IP limit (plan 6.4): 30 typed turns per 10 minutes per ip_hash, kept in process. Correct for one web
// container (PD19); Cloudflare's rate limiting rule is the backstop.

export const IP_LIMIT = 30;
export const IP_WINDOW_MS = 10 * 60_000;
const MAX_KEYS = 50_000;

export type RateDecision = { ok: true } | { ok: false; retryAfterS: number };

export const createRateLimiter = ({
  limit = IP_LIMIT,
  windowMs = IP_WINDOW_MS,
  now = () => Date.now()
}: { limit?: number; windowMs?: number; now?: () => number } = {}) => {
  const hits = new Map<string, number[]>();
  return {
    take: (key: string): RateDecision => {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((at) => t - at < windowMs);
      const oldest = recent[0];
      if (recent.length >= limit && oldest !== undefined) {
        hits.set(key, recent);
        return { ok: false, retryAfterS: Math.max(1, Math.ceil((oldest + windowMs - t) / 1000)) };
      }
      recent.push(t);
      hits.delete(key); // re-insert so the map stays in least-recently-used order
      hits.set(key, recent);
      if (hits.size > MAX_KEYS) {
        const first = hits.keys().next().value;
        if (first !== undefined) hits.delete(first);
      }
      return { ok: true };
    }
  };
};
