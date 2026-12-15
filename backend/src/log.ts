// The only logger in the backend (hard constraint 1: no chat text is ever logged; plan 10.5: no secret is ever
// logged). It is deliberately narrow:
// - a log line is a context, a fixed event name and flat fields of numbers, booleans and short coded strings;
// - a string field is kept only if it looks like an id, a code or a path (no spaces, at most 80 characters), and
//   never if its name suggests a body, text, query, cookie or secret, or if it contains a registered secret;
// - a path field loses its query string;
// - an error is logged as its name, code and the file:line frames of its stack, never its message (a database or
//   validation message can quote the values that caused it).

export type LogValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, LogValue>;
export type LogLevel = 'info' | 'error';
export type LogLine = { level: LogLevel; ctx: string; event: string; fields: Record<string, string | number | boolean | null> };
export type LogSink = (line: LogLine) => void;

export const REDACTED = '[redacted]';
const SAFE_NAME = /^[a-z][a-zA-Z0-9_.]{0,39}$/;
const SAFE_STRING = /^[A-Za-z0-9_.:/@+=,>-]{0,80}$/;
const UNSAFE_KEY = /body|text|message|query|search|cookie|auth|password|secret|token|apikey|api_key|dsn|header/i;
const PATH_KEY = /^(path|route|pathname)$/;

const consoleSink: LogSink = ({ level, ctx, event, fields }) => {
  const line = `[${ctx}]: ${event} ${JSON.stringify(fields)}`;
  if (level === 'error') console.error(line);
  else console.info(line);
};

let sink: LogSink = consoleSink;
let secrets: string[] = [];

/** Values that must never be printed (from config.secretValues). Called once at startup. */
export const registerSecrets = (values: readonly string[]) => {
  secrets = values.filter((v) => v.length >= 8);
};

const cleanString = (key: string, value: string) => {
  const v = PATH_KEY.test(key) ? (value.split(/[?#]/)[0] ?? '') : value;
  if (UNSAFE_KEY.test(key) || !SAFE_STRING.test(v) || secrets.some((s) => v.includes(s))) return REDACTED;
  return v;
};

const cleanFields = (fields: LogFields) => {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (!SAFE_NAME.test(key)) continue;
    if (typeof value === 'string') out[key] = cleanString(key, value);
    else if (typeof value === 'number') out[key] = Number.isFinite(value) ? value : null;
    else out[key] = value;
  }
  return out;
};

const safeLabel = (s: string, fallback: string) => (/^[A-Za-z0-9_./-]{1,40}$/.test(s) ? s : fallback);

/** 'file.ts:12>caller.ts:40' for as many top frames of a stack as fit in a field, from the file names only. */
const framesOf = (stack: string | undefined) =>
  (stack ?? '')
    .split('\n')
    .slice(1)
    .map((l) => /([A-Za-z0-9_.-]+\.[cm]?[jt]sx?):(\d+)(?::\d+)?\)?\s*$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => `${m[1]}:${m[2]}`)
    .reduce((acc, frame) => (!acc ? frame : `${acc}>${frame}`.length <= 80 ? `${acc}>${frame}` : acc), '');

const errorFields = (err: unknown): LogFields => {
  if (!(err instanceof Error)) return { error: typeof err };
  const code = (err as { code?: unknown }).code;
  return {
    error: safeLabel(err.name, 'Error'),
    code: typeof code === 'string' || typeof code === 'number' ? safeLabel(String(code), 'unknown') : undefined,
    at: framesOf(err.stack) || undefined
  };
};

const write = (level: LogLevel, ctx: string, event: string, fields: LogFields) => {
  sink({ level, ctx: safeLabel(ctx, 'app'), event: safeLabel(event, 'event'), fields: cleanFields(fields) });
};

export const log = {
  info: (ctx: string, event: string, fields: LogFields = {}) => write('info', ctx, event, fields),
  error: (ctx: string, event: string, err: unknown, fields: LogFields = {}) =>
    write('error', ctx, event, { ...fields, ...errorFields(err) })
};

/** Tests: send log lines to memory. Returns the captured lines and a function that restores the console sink. */
export const captureLogs = () => {
  const lines: LogLine[] = [];
  const previous = sink;
  sink = (line) => lines.push(line);
  return { lines, restore: () => (sink = previous) };
};
