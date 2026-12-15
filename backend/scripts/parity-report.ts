// Prints a parity report written by `npm run test:parity` (backend/parity-report.json) as a table a person can read.
// Snapshot (step A) differences come first: a different catalogue explains most search (step B) differences.
//
//   npx tsx backend/scripts/parity-report.ts backend/parity-report.json

import { readFileSync } from 'node:fs';
import { z } from 'zod';

const reportSchema = z.array(
  z.object({
    step: z.enum(['A', 'B']),
    caseId: z.string(),
    offset: z.number(),
    field: z.string(),
    demo: z.unknown(),
    postgres: z.unknown()
  })
);

const show = (v: unknown) => {
  const s = JSON.stringify(v) ?? 'undefined';
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
};

const main = () => {
  const file = process.argv[2];
  if (!file) throw new Error('usage: parity-report.ts <parity-report.json>');
  const rows = reportSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  if (!rows.length) {
    console.info('[parity]: no differences');
    return;
  }
  const sorted = [...rows].sort((a, b) => a.step.localeCompare(b.step) || a.offset - b.offset || a.caseId.localeCompare(b.caseId));
  const header = ['step', 'offset', 'case', 'field', 'demo', 'postgres'];
  const table = sorted.map((r) => [r.step, `+${r.offset}d`, r.caseId, r.field, show(r.demo), show(r.postgres)]);
  const widths = header.map((h, i) => Math.max(h.length, ...table.map((row) => (row[i] ?? '').length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ');
  console.info(line(header));
  for (const row of table) console.info(line(row));
  console.info(`[parity]: ${rows.length} difference(s) in ${new Set(rows.map((r) => `${r.caseId}@${r.offset}`)).size} case run(s)`);
  process.exitCode = 1;
};

main();
