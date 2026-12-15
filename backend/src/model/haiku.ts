// The model call (plan 6.6): the demo's request exactly (model, prompt, structured output, limits), made from the
// server inside the turn. It receives only the new message (cut to 300 characters) and the current coded slots,
// and returns only a ModelEvent: the raw form, which core validates again, or a failure reason. Every request goes
// through the egress allowlist. Logged: { ok, reason, ms, tokensIn, tokensOut }, never the message or the answer.

import Anthropic from '@anthropic-ai/sdk';
import type { ModelEvent } from '@wfk/core/chat';
import { MODEL, MODEL_MAX_TOKENS, MODEL_MESSAGE_CHARS, MODEL_SYSTEM, MODEL_TIMEOUT_MS } from '@wfk/core/model-request';
import { MODEL_SLOT_SCHEMA } from '@wfk/core/parser';
import type { SlotModel } from '@wfk/core/ports';
import type { Slots } from '@wfk/core/types';
import type { EgressFetch } from '../egress';
import { log } from '../log';

/** Fixed failure reasons (the only model-related strings that ever reach a log or a metric). */
export const failureReason = (e: unknown): string => {
  if (e instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (e instanceof Anthropic.APIUserAbortError) return 'timeout';
  if (e instanceof Anthropic.RateLimitError) return 'provider_rate_limit';
  if (e instanceof Anthropic.AuthenticationError) return 'provider_auth';
  if (e instanceof Anthropic.APIError) return `provider_error_${e.status ?? 'none'}`;
  if (e instanceof SyntaxError) return 'bad_answer';
  return 'error';
};

export const anthropicSlotModel = ({ apiKey, fetch }: { apiKey: string; fetch: EgressFetch }): SlotModel<AbortSignal> => {
  const client = new Anthropic({ apiKey, timeout: MODEL_TIMEOUT_MS, maxRetries: 0, fetch: (url, init) => fetch(String(url), init) });
  return {
    parse: async (message: string, slots: Slots, signal: AbortSignal): Promise<ModelEvent> => {
      const started = performance.now();
      const done = (event: ModelEvent) => {
        const ms = Math.round(performance.now() - started);
        if ('failed' in event) log.info('model', 'model_call', { ok: false, reason: event.failed, ms });
        else log.info('model', 'model_call', { ok: true, ms, tokensIn: event.tokensIn, tokensOut: event.tokensOut });
        return event;
      };
      try {
        const res = await client.messages.create(
          {
            model: MODEL,
            max_tokens: MODEL_MAX_TOKENS,
            thinking: { type: 'disabled' },
            output_config: { effort: 'low', format: { type: 'json_schema', schema: MODEL_SLOT_SCHEMA as unknown as Record<string, unknown> } },
            system: [{ type: 'text', text: MODEL_SYSTEM, cache_control: { type: 'ephemeral' } }],
            messages: [{ role: 'user', content: JSON.stringify({ message: message.slice(0, MODEL_MESSAGE_CHARS), current_slots: slots }) }]
          },
          { signal }
        );
        if (res.stop_reason !== 'end_turn') return done({ failed: `stop_${res.stop_reason ?? 'none'}` });
        const block = res.content.find((b) => b.type === 'text');
        if (!block || block.type !== 'text') return done({ failed: 'no_answer' });
        const raw: unknown = JSON.parse(block.text);
        if (!raw || typeof raw !== 'object') return done({ failed: 'bad_answer' });
        return done({ raw, tokensIn: res.usage.input_tokens, tokensOut: res.usage.output_tokens });
      } catch (e) {
        return done({ failed: failureReason(e) });
      }
    }
  };
};
