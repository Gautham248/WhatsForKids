// Startup for every process that serves or changes data: validate the config, open the runtime, run the startup
// check (plan 4.7 layer 3). A failure is logged without values and the process exits 1.

import { ConfigError, loadConfig, redactedConfig, startupCheck } from './config';
import { log } from './log';
import { createRuntime, type Runtime } from './runtime';

export type BootResult = { ok: true; runtime: Runtime } | { ok: false; reason: string };

export const boot = async (applicationName: string, source: Record<string, string | undefined> = process.env): Promise<BootResult> => {
  let runtime: Runtime;
  try {
    runtime = createRuntime(loadConfig(source), applicationName);
  } catch (err) {
    const settings = err instanceof ConfigError ? err.problems.map((p) => p.split(':')[0]).join(',') : undefined;
    log.error('startup', 'config_invalid', err, { settings });
    return { ok: false, reason: 'invalid configuration' };
  }
  let sponsoredOn: boolean | null;
  try {
    const check = await startupCheck(runtime.db, runtime.config.env);
    if (!check.ok) {
      // The reason is built by startupCheck from environment names and counts only, so it is printed as is.
      console.error(`[startup]: ${check.reason}`);
      await runtime.close();
      return check;
    }
    // Decision Q4: the sponsored slot is off in production until a priced change turns it on; every start says
    // which way it is, so a switch left on is visible in the logs.
    const ops = await runtime.db.selectFrom('ops_setting').select('sponsored_on').executeTakeFirst();
    sponsoredOn = ops?.sponsored_on ?? null;
  } catch (err) {
    log.error('startup', 'database_unreachable', err, { env: runtime.config.env });
    await runtime.close();
    return { ok: false, reason: 'the database did not answer the startup check' };
  }
  log.info('startup', 'ready', { app: applicationName, ...redactedConfig(runtime.config), sponsoredOn });
  return { ok: true, runtime };
};

/** For process entry points: boot, or exit 1. */
export const bootOrExit = async (applicationName: string): Promise<Runtime> => {
  const result = await boot(applicationName);
  if (!result.ok) process.exit(1);
  return result.runtime;
};
