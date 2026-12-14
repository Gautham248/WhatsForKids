// Brand sales report import (plan 8.5): validated by core, written all-or-nothing. Amounts are stored as paise.
// The product_id column takes our product id or the product's source_url (decision Q5); the row stores the id.

import { sql } from 'kysely';
import { validateSalesRows, type CsvError } from '@wfk/core/csv';
import type { Db } from '../db/client';

export type SalesImportResult = { ok: true; inserted: number } | { ok: false; errors: CsvError[] };

export const importSalesCsv = async (db: Db, text: string, at: Date): Promise<SalesImportResult> => {
  const [brands, products, orders, today] = await Promise.all([
    db.selectFrom('brand').select('id').execute(),
    db.selectFrom('product').select(['id', 'brand_id', 'source_url']).execute(),
    db.selectFrom('brand_sales_report').select(['brand_id', 'order_ref']).execute(),
    sql<{ today: string }>`SELECT app_today(${at.toISOString()}::timestamptz)::text AS today`.execute(db)
  ]);
  const { valid, errors } = validateSalesRows(text, {
    brandIds: new Set(brands.map((b) => b.id)),
    productBrand: new Map(products.map((p) => [p.id, p.brand_id])),
    productByUrl: new Map(products.map((p) => [p.source_url, p.id])),
    existingOrders: new Set(orders.map((o) => `${o.brand_id}|${o.order_ref}`)),
    today: today.rows[0]?.today ?? ''
  });
  if (errors.length) return { ok: false, errors };
  if (valid.length) {
    // The unique (brand_id, order_ref) key still guards against a report imported twice at the same moment.
    await db
      .insertInto('brand_sales_report')
      .values(valid.map((r) => ({ brand_id: r.brandId, product_id: r.productId, order_ref: r.orderRef, sold_on: r.soldOn, amount_paise: r.amountPaise })))
      .execute();
  }
  return { ok: true, inserted: valid.length };
};
