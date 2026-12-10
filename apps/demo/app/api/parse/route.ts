// Server route for the real parser model (Ops switch "Real"). The only server code in the demo.
// It fills the same coded slot form as the rules, never text a parent sees. The browser validates
// the answer again (validateModelSlots) and merges it below the rules.
// Privacy: receives only the new message (cut to 300 characters) and the current slots. Never logs the message.
// Off unless both ANTHROPIC_API_KEY and PARSER_MODEL_ENABLED=1 are set on the server.

import Anthropic from "@anthropic-ai/sdk";
import { MODEL, MODEL_SYSTEM as SYSTEM } from "@wfk/core/model-request";
import { MODEL_SLOT_SCHEMA } from "@wfk/core/parser";

const configured = () => !!process.env.ANTHROPIC_API_KEY && process.env.PARSER_MODEL_ENABLED === "1";

// Best effort per-IP limit. Serverless instances do not share memory, so the Anthropic Console
// spend limit is the real ceiling.
const WINDOW_MS = 10 * 60 * 1000;
const PER_WINDOW = 30;
const hits = new Map<string, { n: number; until: number }>();
function limited(ip: string): boolean {
  const now = Date.now();
  if (hits.size > 5000) hits.clear();
  const h = hits.get(ip);
  if (!h || h.until < now) {
    hits.set(ip, { n: 1, until: now + WINDOW_MS });
    return false;
  }
  h.n++;
  return h.n > PER_WINDOW;
}

const fail = (failed: string, status: number) => Response.json({ failed }, { status });

/** Health check for the Ops page: is the route set up? Never says why not. */
export async function GET() {
  return Response.json({ configured: configured(), model: MODEL });
}

export async function POST(request: Request) {
  if (!configured()) return fail("not configured", 503);
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return fail("rate limited", 429);

  let message = "";
  let slots: unknown = {};
  try {
    const body = (await request.json()) as { message?: unknown; slots?: unknown };
    message = typeof body.message === "string" ? body.message.trim().slice(0, 300) : "";
    slots = body.slots && typeof body.slots === "object" ? body.slots : {};
  } catch {
    return fail("bad request", 400);
  }
  if (!message) return fail("bad request", 400);

  const client = new Anthropic({ timeout: 2000, maxRetries: 0 });
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 400,
      thinking: { type: "disabled" }, // a form fill; thinking would only add delay
      output_config: { effort: "low", format: { type: "json_schema", schema: MODEL_SLOT_SCHEMA as unknown as Record<string, unknown> } },
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: JSON.stringify({ message, current_slots: slots }) }],
    });
    if (res.stop_reason !== "end_turn") return fail(`stop: ${res.stop_reason}`, 502);
    const block = res.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") return fail("no answer", 502);
    const result = JSON.parse(block.text) as unknown;
    if (!result || typeof result !== "object") return fail("bad answer", 502);
    return Response.json({ result, usage: { input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens } });
  } catch (e) {
    // Typed errors only; the message text is never logged.
    if (e instanceof Anthropic.APIConnectionTimeoutError) return fail("timeout", 504);
    if (e instanceof Anthropic.RateLimitError) return fail("provider rate limit", 503);
    if (e instanceof Anthropic.AuthenticationError) return fail("provider auth", 503);
    if (e instanceof Anthropic.APIError) return fail(`provider error ${e.status ?? ""}`.trim(), 502);
    if (e instanceof SyntaxError) return fail("bad answer", 502);
    return fail("error", 500);
  }
}
