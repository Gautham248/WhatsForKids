// GET /out/:id, plan 6.7: record one coded click and send the parent to the brand. The destination is the stored
// purchase route, never anything from the request (hard constraint 6). Only pos, src, c, s and sp are read.

import { sql } from 'kysely';
import { validateSlots } from '@wfk/core/validate';
import type { Slots } from '@wfk/core/types';
import { z } from 'zod';
import type { Runtime } from '../runtime';
import { parseCookies, SESSION_COOKIE } from '../session';
import { pgEventSink } from '../stores/event-sink';

const productId = z.uuid();
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const CHAT_ID = /^c_[A-Za-z0-9_-]{22}$/;
const CLICK_PARAM = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const MAX_SLOTS_PARAM = 2_048;

const NOT_AVAILABLE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Link not available</title></head>
<body><main><h1>Link not available</h1><p>This product cannot be bought through us right now.</p><p><a href="/">Back to chat</a></p></main></body></html>`;

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

const notAvailable = () =>
  new Response(NOT_AVAILABLE_HTML, { status: 404, headers: { ...NO_STORE, 'Content-Type': 'text/html; charset=utf-8' } });

/** `s`: base64url JSON of the coded slots. Anything invalid becomes {} (never an error: the click still counts). */
export const slotsFromParam = (s: string | null): Slots => {
  if (!s || s.length > MAX_SLOTS_PARAM) return {};
  try {
    const checked = validateSlots(JSON.parse(Buffer.from(s, 'base64url').toString('utf8')));
    return checked.ok ? checked.value : {};
  } catch {
    return {};
  }
};

const positionOf = (pos: string | null): number | null => {
  const n = Number(pos);
  return pos !== null && Number.isInteger(n) && n >= 1 && n <= 12 ? n : null;
};

/** The destination: the stored URL, plus `<click_param>=<event id>` when the route's terms name one. */
export const destinationOf = (url: string, terms: unknown, eventId: string): string => {
  const param = terms && typeof terms === 'object' && 'click_param' in terms ? terms.click_param : undefined;
  if (typeof param !== 'string' || !CLICK_PARAM.test(param)) return url;
  const dest = new URL(url);
  dest.searchParams.append(param, eventId);
  return dest.toString();
};

type RouteRow = { route_id: string; url: string; terms: unknown; sponsored_now: boolean };

export const handleOut = async (req: Request, id: string, runtime: Runtime): Promise<Response> => {
  if (!productId.safeParse(id).success) return notAvailable();
  const { db, clock } = runtime;
  const at = clock.now();
  const iso = at.toISOString();

  // 1. A visible product with an active route.
  const { rows } = await sql<RouteRow>`
    SELECT r.id AS route_id, r.url, r.terms, coalesce(p.sponsored_until >= app_today(${iso}::timestamptz), false) AS sponsored_now
    FROM product_visible_at(${iso}::timestamptz) p
    JOIN purchase_route r ON r.product_id = p.id AND r.status = 'active'
    WHERE p.id = ${id}::uuid`.execute(db);
  const route = rows[0];
  if (!route) return notAvailable();

  // 3. Only the known parameters, each checked; the chat must belong to the caller's own session.
  const q = new URL(req.url).searchParams;
  const wishlist = q.get('src') === 'wishlist';
  const cookieSid = parseCookies(req.headers.get('cookie')).get(SESSION_COOKIE);
  const c = q.get('c');
  const owned = await sql<{ session_id: string; chat_id: string | null }>`
    SELECT s.id AS session_id,
           (SELECT ch.id FROM chat ch WHERE ch.id = ${!wishlist && c && CHAT_ID.test(c) ? c : null} AND ch.session_id = s.id) AS chat_id
    FROM session s WHERE s.id = ${cookieSid && TOKEN.test(cookieSid) ? cookieSid : null}`.execute(db);
  const sessionId = owned.rows[0]?.session_id ?? null;
  const chatId = owned.rows[0]?.chat_id ?? null;

  // 4. The event. The sponsored flag needs both the card's claim and a current sponsorship.
  const eventId = await pgEventSink(db).redirect({
    productId: id,
    routeId: route.route_id,
    position: positionOf(q.get('pos')),
    sessionId,
    chatId,
    source: wishlist ? 'wishlist' : 'chat',
    sponsored: q.get('sp') === '1' && route.sponsored_now,
    slots: wishlist ? {} : slotsFromParam(q.get('s')),
    at
  });

  // 2 and 5. The stored destination.
  return new Response(null, {
    status: 302,
    headers: {
      ...NO_STORE,
      Location: destinationOf(route.url, route.terms, eventId),
      'Referrer-Policy': 'strict-origin-when-cross-origin'
    }
  });
};
