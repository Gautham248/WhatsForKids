// rate-limit.ts: 30 typed turns per 10 minutes per ip_hash (plan 6.4).

import { describe, expect, it } from 'vitest';
import { createRateLimiter } from '@/src/rate-limit';

describe('per-IP limiter', () => {
  it('allows 30 in 10 minutes, then answers with the wait, and frees up as the window slides', () => {
    let t = 0;
    const limiter = createRateLimiter({ now: () => t });
    for (let i = 0; i < 30; i++) {
      t = i * 1_000;
      expect(limiter.take('ip-a')).toEqual({ ok: true });
    }
    t = 30_000;
    expect(limiter.take('ip-a')).toEqual({ ok: false, retryAfterS: 570 });
    expect(limiter.take('ip-b')).toEqual({ ok: true });
    t = 600_000; // the first hit (t=0) has left the window
    expect(limiter.take('ip-a')).toEqual({ ok: true });
    expect(limiter.take('ip-a')).toEqual({ ok: false, retryAfterS: 1 });
  });
});
