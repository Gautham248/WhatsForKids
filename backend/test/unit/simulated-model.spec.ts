// The load-test stand-in model: a fixed delay, a fixed slot answer, no tokens, and it stops when the turn times out.

import { describe, expect, it } from 'vitest';
import { simulatedSlotModel } from '@/src/model/simulated';

describe('simulatedSlotModel', () => {
  it('answers slots only, after the delay, with no tokens', async () => {
    const started = Date.now();
    const event = await simulatedSlotModel(50).parse('kuch dikhao', {}, new AbortController().signal);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(event).toEqual({ raw: { intent: 'search', age: '3-5' }, tokensIn: 0, tokensOut: 0 });
  });

  it('gives up as a timeout when the turn aborts it', async () => {
    const ac = new AbortController();
    const pending = simulatedSlotModel(10_000).parse('kuch dikhao', {}, ac.signal);
    ac.abort();
    expect(await pending).toEqual({ failed: 'timeout' });
  });
});
