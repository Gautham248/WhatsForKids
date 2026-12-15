// model/haiku.ts (plan 6.6): the request sent, and every failure mapped to a fixed reason. A fake fetch stands in
// for the provider; it is the egress fetch's place, so no network is used.

import { MODEL, MODEL_SYSTEM } from '@wfk/core/model-request';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLogs } from '@/src/log';
import { anthropicSlotModel } from '@/src/model/haiku';

const CANARY = 'ZQX-canary-7731 my daughter Aisha';
type Sent = { url: string; body: Record<string, unknown> };

const message = (over: Record<string, unknown> = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: MODEL,
  content: [{ type: 'text', text: JSON.stringify({ intent: 'search', age: '3-5' }) }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 812, output_tokens: 40 },
  ...over
});

const fakeProvider = (respond: () => Response | Promise<Response>) => {
  const sent: Sent[] = [];
  // Like real fetch, rejects with an AbortError when the request's signal fires.
  const fetch = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    const aborted = new Promise<never>((_, reject) => {
      const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (init?.signal?.aborted) fail();
      init?.signal?.addEventListener('abort', fail);
    });
    return Promise.race([respond(), aborted]);
  };
  return { sent, model: anthropicSlotModel({ apiKey: 'sk-ant-test-key-000', fetch }) };
};
const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const errorBody = (type: string) => ({ type: 'error', error: { type, message: 'provider says no' } });

let capture = captureLogs();
afterEach(() => {
  capture.restore();
  capture = captureLogs();
});

describe('anthropicSlotModel', () => {
  it('sends the demo request: model, frozen prompt, the message cut to 300 characters and the slots only', async () => {
    const { sent, model } = fakeProvider(() => jsonResponse(200, message()));
    const long = `${CANARY} ${'x'.repeat(400)}`;
    const event = await model.parse(long, { age: '3-5' }, new AbortController().signal);
    expect(event).toEqual({ raw: { intent: 'search', age: '3-5' }, tokensIn: 812, tokensOut: 40 });
    expect(sent).toHaveLength(1);
    expect(new URL(sent[0]?.url ?? '').host).toBe('api.anthropic.com');
    const body = sent[0]?.body ?? {};
    expect(body).toMatchObject({ model: MODEL, max_tokens: 400, thinking: { type: 'disabled' } });
    expect(body.system).toEqual([{ type: 'text', text: MODEL_SYSTEM, cache_control: { type: 'ephemeral' } }]);
    const content = JSON.parse(String((body.messages as { content: string }[])[0]?.content));
    expect(content).toEqual({ message: long.slice(0, 300), current_slots: { age: '3-5' } });
  });

  it.each([
    ['a server error', () => jsonResponse(500, errorBody('api_error')), 'provider_error_500'],
    ['a rate limit', () => jsonResponse(429, errorBody('rate_limit_error')), 'provider_rate_limit'],
    ['a bad key', () => jsonResponse(401, errorBody('authentication_error')), 'provider_auth'],
    ['a cut-off answer', () => jsonResponse(200, message({ stop_reason: 'max_tokens' })), 'stop_max_tokens'],
    ['an answer that is not JSON', () => jsonResponse(200, message({ content: [{ type: 'text', text: CANARY }] })), 'bad_answer'],
    ['an answer with no text block', () => jsonResponse(200, message({ content: [] })), 'no_answer'],
    ['a JSON answer that is not an object', () => jsonResponse(200, message({ content: [{ type: 'text', text: '7' }] })), 'bad_answer']
  ])('maps %s to a fixed reason, and logs no text', async (_label, respond, reason) => {
    const { model } = fakeProvider(respond);
    expect(await model.parse(CANARY, {}, new AbortController().signal)).toEqual({ failed: reason });
    expect(capture.lines).toEqual([{ level: 'info', ctx: 'model', event: 'model_call', fields: { ok: false, reason, ms: expect.any(Number) } }]);
    expect(JSON.stringify(capture.lines)).not.toContain('ZQX');
  });

  it('reports a timeout when the turn’s signal fires', async () => {
    const { model } = fakeProvider(() => new Promise<Response>(() => undefined));
    const event = await model.parse('hi', {}, AbortSignal.timeout(50));
    expect(event).toEqual({ failed: 'timeout' });
  });
});
