// Finding F30: every workspace asks for the same Node version as the backend (pg-boss needs 22.12 or later), so the
// demo's Vercel build and the backend images never run on different majors, and docs/CLAUDE.md says the same.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const engines = (pkg: string) => (JSON.parse(readFileSync(join(ROOT, pkg), 'utf8')) as { engines?: { node?: string } }).engines?.node;

describe('Node engines (F30)', () => {
  it('root, demo and backend all require Node >=22.12', () => {
    expect([engines('package.json'), engines('apps/demo/package.json'), engines('backend/package.json')]).toEqual(['>=22.12', '>=22.12', '>=22.12']);
  });

  it('docs/CLAUDE.md states the same version', () => {
    expect(readFileSync(join(ROOT, 'docs/CLAUDE.md'), 'utf8')).toContain('Node >= 22.12');
  });
});
