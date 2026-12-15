// docs/docs/schema.sql is a generated dump of the migrated schema (plan PD13). pg_dump writes a few lines that depend
// on the machine rather than on the schema (versions, and the random \restrict key pg_dump has written since 16.10);
// they are removed so the file only changes when a migration changes the schema.

export const SCHEMA_DUMP_HEADER = [
  "-- What's for Kids: production database schema (Postgres 16). GENERATED: do not edit.",
  '-- Made by `npm -w backend run db:dump-schema` from a database migrated with every file in migrations/ (the source',
  '-- of truth; the reasons for each table and column are comments in the migration that creates it).',
  '-- CI runs `npm -w backend run db:dump-schema -- --check` and fails if this file is out of date.',
  ''
].join('\n');

const MACHINE_LINES = [/^-- Dumped from database version /, /^-- Dumped by pg_dump version /, /^\\(un)?restrict /];

export const normaliseSchemaDump = (raw: string): string => {
  const body = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !MACHINE_LINES.some((re) => re.test(line)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return `${SCHEMA_DUMP_HEADER}\n${body}\n`;
};
