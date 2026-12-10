// Runs the backend's startup checks and exits 0 or 1 (plan 4.7 layer 3). Used before a deploy switches traffic, and
// by test/api/startup.spec.ts to prove the real entry point exits 1. DATABASE_URL and WFK_ENV come from the
// environment.

import { bootOrExit } from '../src/startup';

const main = async () => {
  const runtime = await bootOrExit('wfk-check');
  await runtime.close();
  console.info('[startup]: checks passed');
};

void main();
