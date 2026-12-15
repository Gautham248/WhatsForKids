// EventSink over Postgres. Rows hold ids, counts and coded slots only (slots_are_coded rejects anything else).

import { sql } from 'kysely';
import type { EventSink } from '@wfk/core/ports';
import type { Db } from '../db/client';

export const pgEventSink = (db: Db): EventSink => ({
  impressions: async (day, productIds) => {
    const counts = new Map<string, number>();
    for (const id of productIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    if (!counts.size) return;
    await db
      .insertInto('product_impression_day')
      .values([...counts].map(([product_id, shown]) => ({ day, product_id, shown })))
      .onConflict((oc) => oc.columns(['day', 'product_id']).doUpdateSet({ shown: sql`product_impression_day.shown + excluded.shown` }))
      .execute();
  },

  redirect: async (e) => {
    const row = await db
      .insertInto('redirect_event')
      .values({
        product_id: e.productId,
        purchase_route_id: e.routeId,
        position: e.position,
        session_id: e.sessionId,
        chat_id: e.chatId,
        source: e.source,
        sponsored: e.sponsored,
        slots: JSON.stringify(e.slots),
        ...(e.at ? { at: e.at } : {})
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  },

  history: async (userId, slots, productIds) => {
    await db
      .insertInto('history_entry')
      .values({ user_id: userId, slots: JSON.stringify(slots), product_ids: [...productIds] })
      .execute();
  }
});
