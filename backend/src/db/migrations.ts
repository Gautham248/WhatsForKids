// Migration files, their checksums and the runner. Shared by scripts/db.ts and the schema tests, so both apply
// migrations exactly the same way.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import pg from 'pg';
import { z } from 'zod';

export const BACKEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MIGRATIONS_DIR = join(BACKEND_DIR, '..', 'migrations');
export const MIGRATIONS_TABLE = 'pgmigrations';
const CHECKSUMS_FILE = join(MIGRATIONS_DIR, 'checksums.json');

export const migrationFiles = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort();

const sha256 = (file: string) => createHash('sha256').update(readFileSync(join(MIGRATIONS_DIR, file))).digest('hex');

const readChecksums = (): Record<string, string> =>
  existsSync(CHECKSUMS_FILE)
    ? z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(CHECKSUMS_FILE, 'utf8')))
    : {};

/** Applied migrations are never edited: a changed rule is a new migration. Returns every mismatch found. */
export const checksumProblems = (): string[] => {
  const recorded = readChecksums();
  const files = migrationFiles();
  const problems: string[] = [];
  for (const file of files) {
    if (!recorded[file]) problems.push(`${file}: no recorded checksum (run db:checksums -- --write after adding it)`);
    else if (recorded[file] !== sha256(file)) problems.push(`${file}: edited after its checksum was recorded`);
  }
  for (const file of Object.keys(recorded)) {
    if (!files.includes(file)) problems.push(`${file}: recorded but the file is missing`);
  }
  return problems;
};

export const checkChecksums = () => {
  const problems = checksumProblems();
  if (problems.length) throw new Error(`migration checksums do not match:\n  ${problems.join('\n  ')}`);
};

/** Records the hash of every migration file. Refuses to overwrite the hash of a file that was edited. */
export const writeChecksums = (): number => {
  const recorded = readChecksums();
  const next = Object.fromEntries(migrationFiles().map((f) => [f, sha256(f)]));
  for (const [file, hash] of Object.entries(recorded)) {
    if (next[file] && next[file] !== hash) {
      throw new Error(`${file} was edited after its checksum was recorded; add a new migration instead`);
    }
  }
  writeFileSync(CHECKSUMS_FILE, `${JSON.stringify(next, null, 2)}\n`);
  return Object.keys(next).length;
};

/** Applies (up) or rolls back (down) `count` migrations in one transaction. Returns the names it ran. */
export const runMigrations = async ({
  databaseUrl,
  direction,
  count
}: {
  databaseUrl: string;
  direction: 'up' | 'down';
  count: number;
}): Promise<string[]> => {
  const applied = await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    ignorePattern: '(\\..*)|(.*\\.json)',
    migrationsTable: MIGRATIONS_TABLE,
    direction,
    count,
    checkOrder: true,
    singleTransaction: true,
    verbose: false,
    log: () => undefined
  });
  return applied.map((m) => m.name);
};

/** Refuses a database whose applied migrations differ from the files (used by db:codegen and db:dump-schema). */
export const assertFullyMigrated = async (databaseUrl: string) => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ name: string }>(`SELECT name FROM ${MIGRATIONS_TABLE} ORDER BY name`);
    const applied = rows.map((r) => r.name);
    const expected = migrationFiles().map((f) => f.replace(/\.sql$/, ''));
    if (JSON.stringify(applied) !== JSON.stringify(expected)) {
      const pending = expected.filter((m) => !applied.includes(m));
      const unknown = applied.filter((m) => !expected.includes(m));
      throw new Error(
        `the database does not match the migration files (pending: ${pending.join(', ') || 'none'}; ` +
          `not in this branch: ${unknown.join(', ') || 'none'}). Run db:migrate first.`
      );
    }
  } finally {
    await client.end();
  }
};
