// Decision Q3: "today" is the India calendar day of the runtime clock's instant. Runtime code never reads the
// system time for a date rule: routes and jobs take `runtime.clock`, and the day comes from dayOf(..., Asia/Kolkata)
// or app_today() in SQL. The only direct reads allowed are injectable timer defaults (cache lifetimes, the per-IP
// window, request signing), none of which decides a calendar day.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const BACKEND = join(import.meta.dirname, '..', '..');
const RUNTIME = ['app', 'src', 'worker', 'instrumentation.ts'];

/** File -> why it may read the system time directly. */
const ALLOWED: Record<string, string> = {
  'src/runtime.ts': 'creates runtime.clock (systemClock), the one clock every route and job reads',
  'src/storage.ts': 'SigV4 request timestamp (injectable)',
  'src/rate-limit.ts': 'per-IP 10-minute window (injectable)',
  'src/stores/ops-settings.ts': '10 s settings cache lifetime (injectable)',
  'src/readers/catalogue.ts': '2 s version-check cache lifetime (injectable); the snapshot day comes from the instant passed in'
};

const files = (path: string): string[] => {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return /\.tsx?$/.test(path) ? [path] : [];
  return readdirSync(path).flatMap((f) => files(join(path, f)));
};

describe('clock reads in runtime code (Q3)', () => {
  const runtime = RUNTIME.flatMap((p) => files(join(BACKEND, p))).filter((f) => !relative(BACKEND, f).startsWith('src/demo-data/'));
  const reads = (f: string) => /Date\.now\(|new Date\(\s*\)|systemClock/.test(readFileSync(f, 'utf8'));

  it('scans the runtime folders', () => {
    expect(runtime.some((f) => f.endsWith('src/turn/handle.ts'))).toBe(true);
  });

  it('only the listed files read the system time', () => {
    expect(runtime.filter(reads).map((f) => relative(BACKEND, f)).sort()).toEqual(Object.keys(ALLOWED).sort());
  });
});
