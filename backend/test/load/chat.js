// Load test B1 (plan 11.8), for k6. Not part of CI: run it against staging, or the Compose stack on a server of the
// production size, with PARSER_MODEL_SIMULATED=1 so typed turns the rules cannot read wait 400 ms instead of
// calling the real model. Steps: docs/runbooks/load-test.md.
//
//   k6 run -e BASE_URL=http://127.0.0.1:3100 backend/test/load/chat.js
//
// Each virtual user is a fresh parent each iteration (cookies cleared): a typed turn, two pill turns, a typed turn,
// one product page and one click-out, with 3 to 8 s of thinking between steps. About 15% of typed turns use words
// only the model reads (the demo's model share was 13.4%).
//
// The server reads the client address from cf-connecting-ip, as it does behind Cloudflare. Run this against the web
// container's port, not through Caddy (Caddy accepts Cloudflare's addresses only), and each virtual user sends its own
// address so the per-address limit measures what 50 different parents would see.

import { check, sleep } from 'k6';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:3100').replace(/\/$/, '');
const DURATION = __ENV.DURATION || '10m';

// Rules-only turns get their own latency series: the 800 ms target (PROVISIONAL until the Schedule B1 text, Q6) is for them (model turns include the 400 ms wait).
const rulesTurn = new Trend('turn_rules_ms', true);
const modelTurn = new Trend('turn_model_ms', true);
const unexpected = new Counter('unexpected_responses');

export const options = {
  scenarios: {
    parents: { executor: 'constant-vus', vus: Number(__ENV.VUS || 50), duration: DURATION, gracefulStop: '30s' }
  },
  thresholds: {
    http_req_failed: ['rate==0'],
    unexpected_responses: ['count==0'],
    turn_rules_ms: ['p(95)<=800'], // PROVISIONAL (Q6): replace with the Schedule B1 figure when the client sends it
    checks: ['rate==1']
  }
};

// Typed openings the rules read (age, interest, budget, occasion), and ones only the model reads.
const RULES_TEXTS = [
  'something for a 4 year old who likes dinosaurs',
  'gift for my 7 year old son under 1500',
  'building toys for a 5 year old',
  'birthday present for a 2 year old girl',
  'art kit for my 9 year old daughter',
  'puzzle for a 6 year old under 1000'
];
const FOLLOW_TEXTS = ['under 2000', 'something for outdoors', 'what about books', 'under 800'];
const MODEL_TEXTS = ['kuch accha sa dikhao', 'koi mast cheez batao', 'kuch naya dikhao na'];
const MODEL_SHARE = 0.15;

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const think = () => sleep(3 + Math.random() * 5);
const clientIp = () => `10.${Math.floor(__VU / 250) % 250}.${__VU % 250}.${(__ITER % 200) + 1}`;

const turn = (state, event, ip) => {
  const usesModel = event.kind === 'text' && MODEL_TEXTS.includes(event.text);
  const res = http.post(`${BASE_URL}/api/chat/turn`, JSON.stringify({ chatId: state.chatId, slots: state.slots, shown: state.shown, event }), {
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    tags: { name: 'POST /api/chat/turn' }
  });
  (usesModel ? modelTurn : rulesTurn).add(res.timings.duration);
  const ok = check(res, { 'turn 200': (r) => r.status === 200 });
  if (!ok) {
    unexpected.add(1, { step: 'turn', status: String(res.status) });
    return null;
  }
  const body = res.json();
  state.chatId = body.chatId;
  state.slots = body.slots;
  state.shown = body.shown;
  return body.reply;
};

const typed = () => (Math.random() < MODEL_SHARE ? pick(MODEL_TEXTS) : null);

export default function () {
  http.cookieJar().clear(BASE_URL);
  const ip = clientIp();
  const state = { chatId: null, slots: {}, shown: [] };

  let reply = turn(state, { kind: 'text', text: typed() || pick(RULES_TEXTS) }, ip);
  for (let i = 0; i < 2 && reply; i++) {
    think();
    const pills = (reply.pills || []).concat(...(reply.groups || []).map((g) => g.pills));
    const pill = pills.length ? pick(pills) : null;
    // A "try" pill carries example words; the app sends those as a typed message, never as an act.
    const event = !pill
      ? { kind: 'act', act: { t: 'age', band: '3-5' } }
      : pill.act.t === 'text'
        ? { kind: 'text', text: pill.act.text }
        : { kind: 'act', act: pill.act };
    reply = turn(state, event, ip);
  }
  if (!reply) return;
  think();
  reply = turn(state, { kind: 'text', text: typed() || pick(FOLLOW_TEXTS) }, ip) || reply;

  const cards = reply.cards || [];
  if (!cards.length) return;
  const position = Math.floor(Math.random() * cards.length);
  const card = cards[position];
  think();
  const page = http.get(`${BASE_URL}/api/products/${card.id}`, { headers: { 'cf-connecting-ip': ip }, tags: { name: 'GET /api/products/:id' } });
  if (!check(page, { 'product 200': (r) => r.status === 200 })) unexpected.add(1, { step: 'product', status: String(page.status) });

  think();
  const out = http.get(`${BASE_URL}/out/${card.id}?pos=${position + 1}&src=chat&c=${state.chatId}${card.sponsored ? '&sp=1' : ''}`, {
    headers: { 'cf-connecting-ip': ip },
    redirects: 0,
    tags: { name: 'GET /out/:id' }
  });
  if (!check(out, { 'out 302': (r) => r.status === 302 && !!r.headers.Location })) unexpected.add(1, { step: 'out', status: String(out.status) });
  think();
}
