// POST /api/chat/turn, plan 6.2 steps 1-11. The server is stateless about the conversation: the client sends the
// coded state (slots, shown ids) and the new event; counts come from the database; the reply is built by core.
// The parent's text lives only in this request: it is never stored, logged or sent back.

import { initialChat, planTextTurnWith, runTurnWith, type Chat, type ModelEvent, type TurnContext, type TurnEvent } from '@wfk/core/chat';
import { dayOf, PRODUCTION_TIME_ZONE } from '@wfk/core/clock';
import { MODEL_TIMEOUT_MS } from '@wfk/core/model-request';
import { llmCostAt } from '@wfk/core/parser';
import { errorResponse, json } from '../http';
import { log } from '../log';
import { cardsOf } from '../readers/cards';
import type { Runtime } from '../runtime';
import { ensureSession, identify } from '../session';
import { pgCapStore } from '../stores/cap-store';
import { pgEventSink } from '../stores/event-sink';
import { pgSpendStore } from '../stores/spend-store';
import { addTurnCounts, turnCountsOf } from '../stores/turn-metrics';
import { parseTurnRequest } from './request';
import { replyOut, type TurnResponse } from './respond';

/** Worst-case size of one model call, for the spend pre-check (plan 6.2 step 8). */
const WORST_CASE_TOKENS = { in: 1_500, out: 400 };
const paiseOf = (rupees: number) => Math.round(rupees * 100);

export const handleTurn = async (req: Request, runtime: Runtime, now: Date = new Date()): Promise<Response> => {
  const { config, db } = runtime;

  // 1. Validate the body.
  const parsed = parseTurnRequest(await req.text());
  if (!parsed) return errorResponse('bad_request');
  const typed = parsed.event.kind === 'text';

  // 2. Session and device.
  const day = dayOf(now, PRODUCTION_TIME_ZONE);
  const who = identify(req, config, day);
  const withCookies = (res: Response) => {
    for (const c of who.setCookies) res.headers.append('Set-Cookie', c);
    return res;
  };

  // 3. Per-IP limit on typed turns.
  if (typed) {
    const decision = runtime.ipLimiter.take(who.ipHash);
    if (!decision.ok) return withCookies(errorResponse('rate_limited', { retryAfterS: decision.retryAfterS }));
  }
  await ensureSession(db, who);

  // 4-6. Chat counters, device counter, settings, spend.
  const caps = pgCapStore(db);
  const chatRow = await caps.openChat(who.sessionId, parsed.chatId);
  const deviceTyped = await caps.guestTypedToday(who.deviceHash, day);
  const ops = await runtime.ops.get();
  const spend = await pgSpendStore(db).state(day);
  const underCaps = (extra: number) => spend.dayPaise + extra < spend.dayCapPaise && spend.monthPaise + extra < spend.monthCapPaise;
  const modelOn = runtime.model !== null && !ops.llmDisabled && !spend.disabled && underCaps(0);

  // 7. The catalogue snapshot (cached by version and IST day).
  const snap = await runtime.catalogue.snapshot(now);

  const ctxWith = (model: boolean): TurnContext => ({
    signedIn: false,
    settings: {
      guestCap: ops.guestChatCap,
      userCap: ops.userChatCap,
      guestDailyCap: ops.guestDailyCap,
      limitSpecific: ops.limitSpecific,
      limitVague: ops.limitVague,
      sponsoredOn: ops.sponsoredOn,
      // Model off means rules only (core's simulated model is a demo feature and is never used here).
      llmDisabled: !model,
      parserModel: model ? 'real' : 'simulated'
    },
    childProfiles: []
  });
  let ctx = ctxWith(modelOn);
  const prev: Chat = {
    ...initialChat(),
    msgs: [],
    seq: 0,
    slots: parsed.slots,
    shown: parsed.shown.filter((id) => snap.byId.has(id)),
    typed: chatRow.typed,
    pillTaps: chatRow.taps
  };
  const deviceCapped = deviceTyped >= ops.guestDailyCap;

  // 8. Text events: the model, only when the rules need it and the worst case still fits under the caps.
  let event: TurnEvent = parsed.event;
  let modelEvent: ModelEvent | undefined;
  if (event.kind === 'text' && modelOn && runtime.model) {
    const plan = planTextTurnWith(ctx, prev, event.text, deviceCapped);
    const worst = paiseOf(llmCostAt(WORST_CASE_TOKENS.in, WORST_CASE_TOKENS.out, ops.usdInrRate));
    if (plan.callModel && underCaps(worst)) {
      modelEvent = await runtime.model.parse(plan.text, prev.slots, AbortSignal.timeout(MODEL_TIMEOUT_MS));
      event = { ...event, model: modelEvent };
    } else if (plan.callModel) {
      ctx = ctxWith(false);
    }
  }
  if (event.kind === 'text') event = { ...event, deviceCapped };

  // 9. The turn.
  const out = runTurnWith(ctx, snap, prev, event, now);

  // 10. All writes in one transaction. No row holds text.
  const typedCounted = out.chat.typed > prev.typed;
  const taps = Math.max(0, out.chat.pillTaps - prev.pillTaps);
  const charged = modelEvent && !('failed' in modelEvent) ? modelEvent : undefined;
  const alerts = await db.transaction().execute(async (trx) => {
    const store = pgCapStore(trx);
    if (typedCounted || taps) await store.countTurn(chatRow.chatId, typedCounted ? 'typed' : 'tap', taps);
    if (typedCounted) await store.countGuestTyped(who.deviceHash, day);
    await pgEventSink(trx).impressions(day, out.shownIds ?? []);
    await addTurnCounts(trx, day, turnCountsOf(out.chat.info, modelEvent !== undefined && 'failed' in modelEvent));
    if (!charged) return [];
    const cost = paiseOf(llmCostAt(charged.tokensIn, charged.tokensOut, ops.usdInrRate));
    return (await pgSpendStore(trx).add(day, charged.tokensIn, charged.tokensOut, cost)).alerts;
  });
  for (const a of alerts) log.info('api/chat/turn', 'spend_alert', { scope: a.scope, pct: a.pct });

  // 11. Respond with the allowlisted fields only.
  const msg = out.chat.msgs.length > prev.msgs.length ? out.chat.msgs[out.chat.msgs.length - 1] : undefined;
  const cards = msg?.cards?.length ? await cardsOf(db, msg.cards, now) : new Map();
  const cap = ctx.signedIn ? ctx.settings.userCap : ctx.settings.guestCap;
  const body: TurnResponse = {
    chatId: chatRow.chatId,
    slots: out.chat.slots,
    shown: out.chat.shown,
    reply: msg ? replyOut(msg, cards) : null,
    caps: {
      typedLeft: Math.max(0, cap - out.chat.typed),
      guestDayLeft: Math.max(0, ops.guestDailyCap - deviceTyped - (typedCounted ? 1 : 0))
    }
  };
  return withCookies(json(body, { headers: { 'Cache-Control': 'no-store' } }));
};
