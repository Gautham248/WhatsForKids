// npm -w backend run csv:export -- --out products.csv   (plan 8.6). Reads the database directly; writes nothing to it.

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { exportProductsCsv } from '@/src/csv/products';
import { bootOrExit } from '@/src/startup';

const main = async () => {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  if (!values.out) {
    console.error('[csv-export]: usage: --out <path.csv>');
    process.exit(2);
  }
  const runtime = await bootOrExit('wfk-cli');
  try {
    const text = await exportProductsCsv(runtime.db);
    writeFileSync(values.out, text);
    console.info(`[csv-export]: wrote ${text.split('\n').length - 2} products`);
  } finally {
    await runtime.close();
  }
};

void main();
