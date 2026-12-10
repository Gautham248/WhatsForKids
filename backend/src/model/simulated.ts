// A stand-in for the model, for load tests only (plan 11.8): waits a fixed time, then answers one fixed slot set.
// Never sends anything anywhere. Records zero tokens, so a long load run cannot reach the spend cap and turn the
// model path off halfway. The config refuses it in production.

import type { ModelEvent } from '@wfk/core/chat';
import type { SlotModel } from '@wfk/core/ports';

export const SIMULATED_DELAY_MS = 400;

export const simulatedSlotModel = (delayMs = SIMULATED_DELAY_MS): SlotModel<AbortSignal> => ({
  parse: (_message, _slots, signal) =>
    new Promise<ModelEvent>((resolve) => {
      const timer = setTimeout(() => resolve({ raw: { intent: 'search', age: '3-5' }, tokensIn: 0, tokensOut: 0 }), delayMs);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve({ failed: 'timeout' });
      });
    })
});
