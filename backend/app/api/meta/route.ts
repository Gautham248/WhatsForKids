// GET /api/meta (plan 6.8): the vocabulary with labels, the result limits and the catalogue version, for the client.
// Read from the database (the vocabulary tables are the production source). Cached by the CDN for 5 minutes.

import { json, route } from '@/src/http';
import { getRuntime } from '@/src/runtime';

export const dynamic = 'force-dynamic';

export const GET = route('api/meta', async () => {
  const { db, catalogue, ops } = getRuntime();
  const [bands, budgets, categories, interests, occasions, settings, version] = await Promise.all([
    db.selectFrom('age_band').select(['slug', 'label', 'min_months', 'max_months']).orderBy('sort').execute(),
    db.selectFrom('budget_cap').select(['cap_inr', 'label']).orderBy('cap_inr').execute(),
    db.selectFrom('category').select(['slug', 'name']).orderBy('slug').execute(),
    db.selectFrom('interest_tag').select(['slug', 'name']).orderBy('slug').execute(),
    db.selectFrom('occasion').select(['slug', 'name']).orderBy('slug').execute(),
    ops.get(),
    catalogue.currentVersion()
  ]);
  return json(
    {
      vocabulary: {
        bands: bands.map((b) => ({ slug: b.slug, label: b.label, minMonths: b.min_months, maxMonths: b.max_months })),
        budgets: budgets.map((b) => ({ cap: b.cap_inr, label: b.label })),
        categories,
        interests,
        occasions
      },
      limits: { specific: settings.limitSpecific, vague: settings.limitVague },
      catalogueVersion: version
    },
    { headers: { 'Cache-Control': 'public, s-maxage=300' } }
  );
});
