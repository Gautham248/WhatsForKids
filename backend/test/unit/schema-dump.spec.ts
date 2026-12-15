// Plan PD13: docs/docs/schema.sql is generated; the machine-dependent lines pg_dump writes are removed so the file
// changes only when the schema does.

import { describe, expect, it } from 'vitest';
import { normaliseSchemaDump, SCHEMA_DUMP_HEADER } from '@/src/db/schema-dump';

describe('normaliseSchemaDump', () => {
  const raw = (version: string, key: string) =>
    [
      '--',
      '-- PostgreSQL database dump',
      '--',
      '',
      `\\restrict ${key}`,
      '',
      `-- Dumped from database version ${version}`,
      `-- Dumped by pg_dump version ${version}`,
      '',
      '',
      '',
      'CREATE TABLE public.t (id int);',
      '',
      `\\unrestrict ${key}`,
      ''
    ].join('\r\n');

  it('gives the same file whatever the minor version and the random restrict key', () => {
    expect(normaliseSchemaDump(raw('16.14', 'abc'))).toBe(normaliseSchemaDump(raw('16.15', 'xyz')));
  });

  it('starts with the generated-file header, keeps the schema and ends with one newline', () => {
    const out = normaliseSchemaDump(raw('16.15', 'k'));
    expect(out.startsWith(SCHEMA_DUMP_HEADER)).toBe(true);
    expect(out).toContain('CREATE TABLE public.t (id int);');
    expect(out).not.toMatch(/restrict|Dumped/);
    expect(out).not.toContain('\r');
    expect(out).not.toMatch(/\n{3}/);
    expect(out.endsWith(';\n')).toBe(true);
  });
});
