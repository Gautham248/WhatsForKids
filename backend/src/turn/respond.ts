// The response of POST /api/chat/turn (plan 6.2). An allowlist: only these fields are copied out of the turn. Never
// TurnInfo, the parent's text, parse details or the model's raw answer. Card reasons are approved reason_line text.

import type { Msg, Pill, PillGroup } from '@wfk/core/chat';
import type { Slots } from '@wfk/core/types';
import type { CardSummary } from '../readers/cards';

export type CardOut = CardSummary & { reason: string | null; tag: string | null; sponsored: boolean; note: string | null };
export type PillOut = Pick<Pill, 'label' | 'act'> & { kind?: 'try' };
export type ReplyOut = {
  text: string;
  cards: CardOut[];
  pills: PillOut[];
  groups: { key: string; label: string; mode: 'one' | 'many'; max?: number; pills: PillOut[] }[];
  hint: string | null;
};
export type TurnResponse = {
  chatId: string;
  slots: Slots;
  shown: string[];
  reply: ReplyOut | null;
  caps: { typedLeft: number; guestDayLeft: number | null };
};

const pillOut = (p: Pill): PillOut => ({ label: p.label, act: p.act, ...(p.kind ? { kind: p.kind } : {}) });
const groupOut = (g: PillGroup) => ({
  key: g.key,
  label: g.label,
  mode: g.mode,
  ...(g.max !== undefined ? { max: g.max } : {}),
  pills: g.pills.map(pillOut)
});

/** The bot message as the client may see it. Cards whose product is no longer visible are dropped. */
export const replyOut = (msg: Msg, cards: ReadonlyMap<string, CardSummary>): ReplyOut => ({
  text: msg.text,
  cards: (msg.cards ?? []).flatMap((id) => {
    const card = cards.get(id);
    if (!card) return [];
    const info = msg.cardInfo?.[id];
    return [{ ...card, reason: info?.reason ?? null, tag: info?.tag ?? null, sponsored: info?.sponsored === true, note: info?.note ?? null }];
  }),
  pills: (msg.pills ?? []).map(pillOut),
  groups: (msg.groups ?? []).map(groupOut),
  hint: msg.hint ?? null
});
