// The response side of every route (plan 6.1): JSON helpers, the fixed error format and the route wrapper that adds
// a request id, the staging header and one access-log line, and turns any thrown error into a plain 500.
// An error body is a fixed template per code and never echoes any part of the request.

import { randomUUID } from 'node:crypto';
import { log } from './log';
import { getRuntime } from './runtime';

export const ERRORS = {
  bad_request: { status: 400, message: 'The request was not valid.' },
  unauthorized: { status: 401, message: 'Sign in to continue.' },
  forbidden: { status: 403, message: 'You do not have access to this.' },
  cross_site: { status: 403, message: 'The request did not come from this site.' },
  not_found: { status: 404, message: 'Not found.' },
  same_stage: { status: 409, message: 'The product is already at this stage.' },
  skip_reason_required: { status: 400, message: 'Skipping stages needs a recorded reason.' },
  gate_failed: { status: 409, message: 'The publish gate failed; the product was not published.' },
  source_url_taken: { status: 409, message: 'Another product already has this source URL.' },
  line_approved: { status: 409, message: 'An approved line cannot be changed here.' },
  method_not_allowed: { status: 405, message: 'Method not allowed.' },
  unsupported_media_type: { status: 415, message: 'The request body must be JSON.' },
  turn_cap: { status: 429, message: "You've reached the message limit for this chat." },
  device_cap: { status: 429, message: "You've reached today's chat limit on this device." },
  rate_limited: { status: 429, message: 'Too many requests. Please try again shortly.' },
  unavailable: { status: 503, message: 'The service is unavailable. Please try again shortly.' },
  internal: { status: 500, message: 'Something went wrong.' }
} as const satisfies Record<string, { status: number; message: string }>;
export type ErrorCode = keyof typeof ERRORS;

const JSON_TYPE = 'application/json; charset=utf-8';

export const json = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) => {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', JSON_TYPE);
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
};

export const errorResponse = (
  code: ErrorCode,
  {
    retryAfterS = null,
    allow,
    detail
  }: {
    retryAfterS?: number | null;
    /** For 405: the methods the route accepts. */
    allow?: string;
    /** Server-made detail (for example the failing gate checks from SQL); never text from the request. */
    detail?: readonly string[];
  } = {}
) => {
  const { status, message } = ERRORS[code];
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (retryAfterS !== null) headers['Retry-After'] = String(retryAfterS);
  if (allow) headers.Allow = allow;
  return json({ error: { code, message, retryAfterS, ...(detail ? { detail } : {}) } }, { status, headers });
};

type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

/** Wraps a route handler. `name` is the log context, e.g. 'api/health'. */
export const route =
  <C>(name: string, handler: Handler<C>): Handler<C> =>
  async (req, ctx) => {
    const started = performance.now();
    const requestId = randomUUID();
    let res: Response;
    try {
      res = await handler(req, ctx);
    } catch (err) {
      log.error(name, 'unhandled', err, { requestId });
      res = errorResponse('internal');
    }
    // Rebuild so the headers are writable whatever kind of Response the handler returned.
    const out = new Response(res.body, { status: res.status, statusText: res.statusText, headers: new Headers(res.headers) });
    out.headers.set('X-Request-Id', requestId);
    out.headers.set('X-Content-Type-Options', 'nosniff');
    if (getRuntime().config.env === 'staging') out.headers.set('X-WFK-Env', 'staging');
    // The route template only (the log context, e.g. 'out' for /out/:id): no ids from the path, no query (plan 7.4).
    log.info(name, 'request', {
      method: req.method,
      status: out.status,
      ms: Math.round(performance.now() - started),
      requestId
    });
    return out;
  };
