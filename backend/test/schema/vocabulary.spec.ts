// The vocabulary tables hold exactly the values in packages/core/src/types.ts (plan section 4.2), so the parser and
// the catalogue cannot drift apart.

import { BAND_MONTHS, BANDS, BUDGETS, CATEGORIES, INTERESTS, type Occasion } from '@wfk/core/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../helpers/test-db';

const OCCASIONS = Object.keys({ birthday: true, festival: true, return_gift: true } satisfies Record<Occasion, true>);

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb({ env: 'ci' });
});
afterAll(async () => {
  await db.drop();
});

const rows = async (sql: string) => (await db.client.query(sql)).rows;

describe('vocabulary', () => {
  it('age bands match BANDS and BAND_MONTHS, in order', async () => {
    expect(await rows('SELECT slug, min_months, max_months FROM age_band ORDER BY sort')).toEqual(
      BANDS.map((slug) => ({ slug, min_months: BAND_MONTHS[slug][0], max_months: BAND_MONTHS[slug][1] }))
    );
  });

  it('budget caps match BUDGETS', async () => {
    expect((await rows('SELECT cap_inr FROM budget_cap ORDER BY cap_inr')).map((r) => r.cap_inr)).toEqual(BUDGETS);
  });

  it('categories match CATEGORIES, names included', async () => {
    const actual = Object.fromEntries((await rows('SELECT slug, name FROM category')).map((r) => [r.slug, r.name]));
    expect(actual).toEqual(CATEGORIES);
  });

  it('interests match INTERESTS, names included', async () => {
    const actual = Object.fromEntries((await rows('SELECT slug, name FROM interest_tag')).map((r) => [r.slug, r.name]));
    expect(actual).toEqual(INTERESTS);
  });

  it('occasions match the Occasion type', async () => {
    expect((await rows('SELECT slug FROM occasion ORDER BY slug')).map((r) => r.slug)).toEqual([...OCCASIONS].sort());
  });
});
