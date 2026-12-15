// The body of POST /api/chat/turn (plan 6.2), validated strictly before any work: unknown keys, non-vocabulary
// slot values, text acts or over-long text give 400. Nothing in a refused body is ever echoed or logged.

import type { Act, TurnEvent } from '@wfk/core/chat';
import type { Slots } from '@wfk/core/types';
import { validateAct, validateSlots } from '@wfk/core/validate';
import { z } from 'zod';

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_TEXT_BYTES = 2_000;
export const MAX_SHOWN = 100;

const bodySchema = z.strictObject({
  chatId: z.string().max(64).nullable(),
  slots: z.unknown(),
  shown: z.array(z.string().max(64)).max(MAX_SHOWN),
  event: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('text'),
      text: z.string().refine((t) => Buffer.byteLength(t, 'utf8') <= MAX_TEXT_BYTES),
      acts: z.array(z.unknown()).max(12).optional()
    }),
    z.strictObject({ kind: z.literal('act'), act: z.unknown() })
  ])
});

export type TurnRequest = { chatId: string | null; slots: Slots; shown: string[]; event: TurnEvent };

/** The parsed request, or null for any invalid body. */
export const parseTurnRequest = (raw: string): TurnRequest | null => {
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const body = bodySchema.safeParse(json);
  if (!body.success) return null;
  const slots = validateSlots(body.data.slots);
  if (!slots.ok) return null;
  const { event } = body.data;
  if (event.kind === 'act') {
    const act = validateAct(event.act);
    return act.ok ? { chatId: body.data.chatId, slots: slots.value, shown: body.data.shown, event: { kind: 'act', act: act.value } } : null;
  }
  const acts: Act[] = [];
  for (const a of event.acts ?? []) {
    const checked = validateAct(a);
    if (!checked.ok) return null;
    acts.push(checked.value);
  }
  return {
    chatId: body.data.chatId,
    slots: slots.value,
    shown: body.data.shown,
    event: { kind: 'text', text: event.text, ...(acts.length ? { acts } : {}) }
  };
};
