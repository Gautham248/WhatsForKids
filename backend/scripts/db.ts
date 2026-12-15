// Database command line: migrations, environment naming and migration checksums.
//
//   npm -w backend run db:migrate                 apply every pending migration (checksums checked first)
//   npm -w backend run db:down -- [--count N|--all]  roll back (default one migration)
//   npm -w backend run db:init -- --env <name>    migrate, then name this database's environment once
//   npm -w backend run db:checksums -- --write    record the SHA-256 of every migration file (after adding one)
//   npm -w backend run db:checksums               fail if an applied migration file was edited
//
// Runs as the migration user, which owns the schema (plans/m2-plan.md 5.1): DATABASE_URL_OWNER, or the Docker secret
// file named by DATABASE_URL_OWNER_FILE (the migrate container), or backend/.env. DATABASE_URL and DATABASE_URL_FILE
// are still read when no owner URL is set, so a database without the role split keeps working.
// `migrate` and `init` also install or upgrade pg-boss's schema and grant wfk_app its runtime rights.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import { BACKEND_DIR, checkChecksums, runMigrations, writeChecksums } from '../src/db/migrations';
import { installPgBoss } from '../src/db/pgboss-install';

const ENVIRONMENTS = ['dev', 'ci', 'staging', 'production'] as const;

const envSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// URL')
});

type Command =
  | { name: 'migrate' }
  | { name: 'down'; count: number }
  | { name: 'init'; env: (typeof ENVIRONMENTS)[number] }
  | { name: 'checksums'; write: boolean };

const parseArgs = (argv: string[]): Command => {
  const [name, ...rest] = argv;
  const flag = (key: string) => {
    const i = rest.indexOf(key);
    return i >= 0 ? (rest[i + 1] ?? '') : undefined;
  };
  switch (name) {
    case 'migrate':
      return { name };
    case 'down': {
      if (rest.includes('--all')) return { name, count: Infinity };
      const count = z.coerce.number().int().positive().parse(flag('--count') ?? '1');
      return { name, count };
    }
    case 'init':
      return { name, env: z.enum(ENVIRONMENTS).parse(flag('--env')) };
    case 'checksums':
      return { name, write: rest.includes('--write') };
    default:
      throw new Error(`unknown command "${name ?? ''}": use migrate, down, init or checksums`);
  }
};

const migrate = async (databaseUrl: string, direction: 'up' | 'down', count: number) => {
  const applied = await runMigrations({ databaseUrl, direction, count });
  console.info(`[db]: ${direction} ${applied.length} migration(s)${applied.length ? `: ${applied.join(', ')}` : ''}`);
  if (direction === 'up') {
    await installPgBoss(databaseUrl);
    console.info('[db]: pg-boss schema current; queues created; wfk_app granted');
  }
};

/** Name this database's environment. Idempotent for the same name; refuses to rename. */
const init = async (databaseUrl: string, env: (typeof ENVIRONMENTS)[number]) => {
  await migrate(databaseUrl, 'up', Infinity);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const current = await client.query<{ env: string }>('SELECT env FROM deployment_env');
    const existing = current.rows[0]?.env;
    if (existing && existing !== env) {
      throw new Error(`this database is already "${existing}"; it cannot become "${env}"`);
    }
    if (!existing) await client.query('INSERT INTO deployment_env (env) VALUES ($1)', [env]);
    console.info(`[db]: environment is ${env}`);
  } finally {
    await client.end();
  }
};

const main = async () => {
  const envFile = join(BACKEND_DIR, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const command = parseArgs(process.argv.slice(2));
  if (command.name === 'checksums') {
    if (command.write) {
      console.info(`[db]: recorded ${writeChecksums()} migration checksums`);
    } else {
      checkChecksums();
      console.info('[db]: migration checksums match');
    }
    return;
  }
  const readFile = (name: string | undefined) => (name ? readFileSync(name, 'utf8').trim() : undefined);
  const { DATABASE_URL } = envSchema.parse({
    DATABASE_URL:
      process.env.DATABASE_URL_OWNER ??
      readFile(process.env.DATABASE_URL_OWNER_FILE) ??
      process.env.DATABASE_URL ??
      readFile(process.env.DATABASE_URL_FILE)
  });
  checkChecksums();
  if (command.name === 'migrate') await migrate(DATABASE_URL, 'up', Infinity);
  else if (command.name === 'down') await migrate(DATABASE_URL, 'down', command.count);
  else await init(DATABASE_URL, command.env);
};

main().catch((err: unknown) => {
  console.error(`[db]: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
