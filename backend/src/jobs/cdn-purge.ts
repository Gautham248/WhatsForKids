// cdn.purge: drains cdn_purge_outbox. Rows are claimed with SKIP LOCKED inside a transaction that also holds them
// while Cloudflare is called, so two workers never purge the same row and a failed call leaves every row in place for
// pg-boss to retry. Without a CDN configured (dev, ci) there is nothing cached, so the rows are just cleared.

import { sql } from 'kysely';
import { PURGE_BATCH, productUrls, type CdnPurger } from '../cdn';
import type { Db } from '../db/client';
import { log } from '../log';

/** Rows claimed per run: a few purge calls' worth, so one run stays short. */
const ROWS_PER_RUN = 300;

export const drainPurgeOutbox = async (db: Db, cdn: { purger: CdnPurger; origin: string } | null): Promise<{ rows: number; urls: number }> =>
  db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ id: string; product_id: string; photo_asset_id: string | null }>`
      SELECT o.id, o.product_id, p.photo_asset_id
      FROM (SELECT id, product_id FROM cdn_purge_outbox ORDER BY id LIMIT ${ROWS_PER_RUN} FOR UPDATE SKIP LOCKED) o
      LEFT JOIN product p ON p.id = o.product_id`.execute(trx);
    if (!rows.length) return { rows: 0, urls: 0 };
    const urls = cdn ? [...new Set(rows.flatMap((r) => productUrls(cdn.origin, r.product_id, r.photo_asset_id)))] : [];
    for (let i = 0; i < urls.length; i += PURGE_BATCH) await cdn?.purger.purge(urls.slice(i, i + PURGE_BATCH));
    await trx.deleteFrom('cdn_purge_outbox').where('id', 'in', rows.map((r) => r.id)).execute();
    log.info('jobs/cdn-purge', 'purged', { rows: rows.length, urls: urls.length, cdn: cdn ? 'cloudflare' : 'none' });
    return { rows: rows.length, urls: urls.length };
  });
