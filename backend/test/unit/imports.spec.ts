// Plan 2.3: runtime code (app, src, worker, instrumentation) never imports the demo or synthetic data. Only scripts
// and tests may; src/demo-data holds the loader those scripts use and is itself never imported by runtime code.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const BACKEND = join(import.meta.dirname, '..', '..');
const RUNTIME = ['app', 'src', 'worker', 'instrumentation.ts'];

const files = (path: string): string[] => {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return /\.tsx?$/.test(path) ? [path] : [];
  return readdirSync(path).flatMap((f) => files(join(path, f)));
};

describe('runtime imports', () => {
  const runtime = RUNTIME.flatMap((p) => files(join(BACKEND, p))).filter((f) => !relative(BACKEND, f).startsWith('src/demo-data/'));

  it('scans the runtime folders', () => {
    expect(runtime.some((f) => f.endsWith('src/http.ts'))).toBe(true);
  });

  it('no runtime file mentions demo-data', () => {
    expect(runtime.filter((f) => readFileSync(f, 'utf8').includes('demo-data')).map((f) => relative(BACKEND, f))).toEqual([]);
  });
});
