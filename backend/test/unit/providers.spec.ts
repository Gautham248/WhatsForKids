// Plan 10.6: providers.ts and providers.md list the same outbound hosts, so no dependency is added in code without
// its row (data sent, region, retention, deletion), and no row claims a host the code does not call.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '@/src/providers';

const REPO = join(import.meta.dirname, '..', '..', '..');
const HOSTS_COLUMN = 'Backend egress hosts';

/** The providers table: name (before any parenthesis) → egress cell. */
const readRows = () => {
  const lines = readFileSync(join(REPO, 'providers.md'), 'utf8').split('\n');
  const headerAt = lines.findIndex((l) => l.startsWith('| Provider |'));
  const header = (lines[headerAt] ?? '').split('|').map((c) => c.trim());
  const col = header.indexOf(HOSTS_COLUMN);
  const rows = new Map<string, string>();
  for (const line of lines.slice(headerAt + 2)) {
    if (!line.startsWith('|')) break;
    const cells = line.split('|').map((c) => c.trim());
    rows.set((cells[1] ?? '').replace(/\s*\(.*$/, ''), cells[col] ?? '');
  }
  return { col, rows };
};

const egressOf = (p: (typeof PROVIDERS)[number]) => ('hosts' in p ? p.hosts.map((h) => `\`${h}\``).join(', ') : `from \`${p.hostFromConfig}\``);

describe('providers.md and providers.ts', () => {
  const { col, rows } = readRows();

  it(`has a "${HOSTS_COLUMN}" column`, () => {
    expect(col).toBeGreaterThan(0);
    expect(rows.size).toBeGreaterThan(5);
  });

  it.each(PROVIDERS.map((p) => [p.name, p] as const))('%s has a row listing exactly its hosts', (name, p) => {
    expect(rows.get(name)).toBe(egressOf(p));
  });

  it('every row with egress hosts is in providers.ts', () => {
    const inCode = new Set(PROVIDERS.map((p) => p.name));
    const withHosts = [...rows].filter(([, cell]) => cell !== '—').map(([name]) => name);
    expect(withHosts.filter((n) => !inCode.has(n))).toEqual([]);
  });
});
