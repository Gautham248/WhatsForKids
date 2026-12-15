// Catalogue CSV import and export over Postgres (plan 8). Validation is core's; this file loads what it needs and
// applies a file all-or-nothing. Changes go through ordinary SQL, so version bumps, purge rows and the publish gate
// all apply, and CSV never changes a product's stage (new products start as `discovered`).

import { sql } from 'kysely';
import {
  productsToCsv,
  validateProductRows,
  type CsvError,
  type CsvWarning,
  type ProductCsvContext,
  type ProductExportRow,
  type ProductRow
} from '@wfk/core/csv';
import type { Db } from '../db/client';

export type ImportResult =
  | { ok: true; created: number; updated: number; unchanged: number; warnings: CsvWarning[] }
  | { ok: false; errors: CsvError[]; warnings: CsvWarning[] };

export const productCsvContext = async (db: Db, at: Date): Promise<ProductCsvContext> => {
  const [categories, interests, occasions, brands, products, today] = await Promise.all([
    db.selectFrom('category').select('slug').execute(),
    db.selectFrom('interest_tag').select('slug').execute(),
    db.selectFrom('occasion').select('slug').execute(),
    db.selectFrom('brand').select(['id', 'name', 'url']).execute(),
    db.selectFrom('product').select(['id', 'source_url']).execute(),
    sql<{ today: string }>`SELECT app_today(${at.toISOString()}::timestamptz)::text AS today`.execute(db)
  ]);
  return {
    categories: new Set(categories.map((c) => c.slug)),
    interests: new Set(interests.map((i) => i.slug)),
    occasions: new Set(occasions.map((o) => o.slug)),
    brands,
    products: new Map(products.map((p) => [p.id, p.source_url])),
    today: today.rows[0]?.today ?? ''
  };
};

const columnsOf = (r: ProductRow) => ({
  brand_id: r.brandId,
  source_url: r.sourceUrl,
  name: r.name,
  price_paise: r.pricePaise,
  price_as_of: r.priceAsOf,
  category_slug: r.category,
  age_min_months: r.ageMinMonths,
  age_max_months: r.ageMaxMonths,
  material: r.material,
  pieces: r.pieces,
  availability_note: r.availabilityNote,
  short_description: r.shortDescription,
  giftable: r.giftable,
  curator_boost: r.curatorBoost
});

/**
 * Replaces the product's rows in a link table (interests, occasions) only if the set differs, so an unchanged row
 * fires no trigger and counts as unchanged. Returns whether it changed anything.
 */
const syncLinks = async (
  trx: Db,
  table: 'product_interest' | 'product_occasion',
  productId: string,
  wanted: readonly string[]
): Promise<boolean> => {
  const column = table === 'product_interest' ? 'interest_slug' : 'occasion_slug';
  const { rows } = await sql<{ slug: string }>`SELECT ${sql.ref(column)} AS slug FROM ${sql.table(table)} WHERE product_id = ${productId}::uuid`.execute(trx);
  const current = rows.map((r) => r.slug).sort();
  const next = [...wanted].sort();
  if (current.join('|') === next.join('|')) return false;
  await sql`DELETE FROM ${sql.table(table)} WHERE product_id = ${productId}::uuid`.execute(trx);
  for (const slug of next) await sql`INSERT INTO ${sql.table(table)} (product_id, ${sql.ref(column)}) VALUES (${productId}::uuid, ${slug})`.execute(trx);
  return true;
};

/**
 * Writes validated rows in one transaction. A row whose values are all unchanged is not touched at all. A row from a
 * file without the occasions column (occasions null) leaves the product's occasions as they are.
 */
export const applyProductRows = async (db: Db, rows: readonly ProductRow[]) =>
  db.transaction().execute(async (trx) => {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const cols = columnsOf(r);
      let id = r.id;
      let changed = false;
      if (id === null) {
        id = (await trx.insertInto('product').values(cols).returning('id').executeTakeFirstOrThrow()).id;
        created++;
      } else {
        // Compare first: an UPDATE that matches no row still fires product's statement triggers (a version bump).
        const differs = await sql<{ id: string }>`
          SELECT id FROM product
          WHERE id = ${id}::uuid
            AND (brand_id, source_url, name, price_paise, price_as_of, category_slug, age_min_months, age_max_months,
                 material, pieces, availability_note, short_description, giftable, curator_boost)
             IS DISTINCT FROM
                (${cols.brand_id}::uuid, ${cols.source_url}, ${cols.name}, ${cols.price_paise}::int, ${cols.price_as_of}::date,
                 ${cols.category_slug}, ${cols.age_min_months}::int, ${cols.age_max_months}::int, ${cols.material}, ${cols.pieces},
                 ${cols.availability_note}, ${cols.short_description}, ${cols.giftable}, ${cols.curator_boost}::smallint)`.execute(trx);
        if (differs.rows.length) {
          await trx.updateTable('product').set(cols).where('id', '=', id).execute();
          changed = true;
        }
      }
      if (await syncLinks(trx, 'product_interest', id, r.interests)) changed = true;
      if (r.occasions !== null && (await syncLinks(trx, 'product_occasion', id, r.occasions))) changed = true;
      if (r.id !== null && changed) updated++;
    }
    return { created, updated, unchanged: rows.length - created - updated };
  });

/** Validates the whole file, then writes it only if every row is valid (plan 8.2). */
export const importProductsCsv = async (db: Db, text: string, at: Date): Promise<ImportResult> => {
  const { valid, errors, warnings } = validateProductRows(text, await productCsvContext(db, at));
  if (errors.length) return { ok: false, errors, warnings };
  return { ok: true, ...(await applyProductRows(db, valid)), warnings };
};

/** Every product, ordered by id, as the export file. */
export const exportProductsCsv = async (db: Db): Promise<string> => {
  const rows = await db
    .selectFrom('product as p')
    .select([
      'p.id',
      'p.brand_id',
      'p.source_url',
      'p.name',
      'p.price_paise',
      sql<string>`p.price_as_of::text`.as('price_as_of'),
      'p.category_slug',
      'p.age_min_months',
      'p.age_max_months',
      sql<string[]>`coalesce((SELECT array_agg(i.interest_slug ORDER BY i.interest_slug) FROM product_interest i WHERE i.product_id = p.id), '{}')`.as('interests'),
      sql<string[]>`coalesce((SELECT array_agg(o.occasion_slug ORDER BY o.occasion_slug) FROM product_occasion o WHERE o.product_id = p.id), '{}')`.as('occasions'),
      'p.material',
      'p.pieces',
      'p.availability_note',
      'p.short_description',
      'p.giftable',
      'p.curator_boost',
      'p.status'
    ])
    .orderBy('p.id')
    .execute();
  return productsToCsv(
    rows.map(
      (r): ProductExportRow => ({
        id: r.id,
        brandId: r.brand_id,
        sourceUrl: r.source_url,
        name: r.name,
        pricePaise: r.price_paise,
        priceAsOf: r.price_as_of,
        category: r.category_slug,
        ageMinMonths: r.age_min_months,
        ageMaxMonths: r.age_max_months,
        interests: r.interests,
        occasions: r.occasions,
        material: r.material,
        pieces: r.pieces,
        availabilityNote: r.availability_note,
        shortDescription: r.short_description,
        giftable: r.giftable,
        curatorBoost: r.curator_boost,
        status: r.status
      })
    )
  );
};
