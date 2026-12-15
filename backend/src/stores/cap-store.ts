// CapStore over Postgres (plan 6.2 steps 4-5 and 10). Counts live in chat and guest_device_day; the client never
// sends a count. Pass a transaction as `db` to make the writes part of the turn's single transaction.

import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { CapStore } from '@wfk/core/ports';
import type { Db } from '../db/client';

/** A server-issued chat id: 'c_' and 128 random bits. */
export const newChatId = () => `c_${randomBytes(16).toString('base64url')}`;
const CHAT_ID = /^c_[A-Za-z0-9_-]{22}$/;

export const pgCapStore = (db: Db): CapStore => ({
  openChat: async (sessionId, chatId) => {
    if (chatId && CHAT_ID.test(chatId)) {
      const row = await db
        .selectFrom('chat')
        .select(['typed_count', 'tap_count'])
        .where('id', '=', chatId)
        .where('session_id', '=', sessionId)
        .executeTakeFirst();
      if (row) return { chatId, typed: row.typed_count, taps: row.tap_count };
    }
    // Unknown, malformed or another session's chat: a new chat. A client-chosen id is never adopted.
    const id = newChatId();
    await db.insertInto('chat').values({ id, session_id: sessionId }).execute();
    return { chatId: id, typed: 0, taps: 0 };
  },

  countTurn: async (chatId, kind, taps) => {
    const row = await db
      .updateTable('chat')
      .set((eb) => ({
        turn_count: eb('turn_count', '+', 1),
        typed_count: kind === 'typed' ? eb('typed_count', '+', 1) : eb.ref('typed_count'),
        // A typed turn can also carry picked pills (text plus pills), so taps count on either kind.
        tap_count: eb('tap_count', '+', Math.max(0, Math.trunc(taps)))
      }))
      .where('id', '=', chatId)
      .returning('session_id')
      .executeTakeFirst();
    if (row?.session_id) {
      await db
        .updateTable('session')
        .set((eb) => ({ turn_count: eb('turn_count', '+', 1) }))
        .where('id', '=', row.session_id)
        .execute();
    }
  },

  guestTypedToday: async (deviceHash, day) => {
    const row = await db
      .selectFrom('guest_device_day')
      .select('typed_count')
      .where('device_hash', '=', deviceHash)
      .where('day', '=', day)
      .executeTakeFirst();
    return row?.typed_count ?? 0;
  },

  countGuestTyped: async (deviceHash, day) => {
    await db
      .insertInto('guest_device_day')
      .values({ device_hash: deviceHash, day, typed_count: 1 })
      .onConflict((oc) => oc.columns(['device_hash', 'day']).doUpdateSet({ typed_count: sql`guest_device_day.typed_count + 1` }))
      .execute();
  }
});
