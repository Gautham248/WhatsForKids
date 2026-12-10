// What a result card shows (plan 6.2 response), for the few products on this turn's cards. Read through
// product_visible_at, so a product hidden between the snapshot and now never gets a card.

import { sql } from 'kysely';
import type { Db } from '../db/client';
import { rupees } from './catalogue';

export type CardSummary = { id: string; name: string; brandName: string; price: number; priceAsOf: string; photoUrl: string | null };

type CardRow = { id: string; name: string; brand_name: string; price_paise: number; price_as_of: string; photo_asset_id: string | null };

export const cardsOf = async (db: Db, ids: readonly string[], at: Date): Promise<Map<string, CardSummary>> => {
  if (!ids.length) return new Map();
  const { rows } = await sql<CardRow>`
    SELECT p.id, p.name, b.name AS brand_name, p.price_paise, p.price_as_of::text AS price_as_of, p.photo_asset_id
    FROM product_visible_at(${at.toISOString()}::timestamptz) p JOIN brand b ON b.id = p.brand_id
    WHERE p.id = ANY(${[...ids]}::uuid[])`.execute(db);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        name: r.name,
        brandName: r.brand_name,
        price: rupees(r.price_paise),
        priceAsOf: r.price_as_of,
        photoUrl: r.photo_asset_id ? `/img/${r.photo_asset_id}` : null
      }
    ])
  );
};
