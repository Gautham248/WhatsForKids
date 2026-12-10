// retention.purge (nightly, 02:00 IST; plan 6.5 and 10.7): session, chat and guest_device_day rows older than 30 days
// are deleted. First, the day's chat and click numbers are copied into metrics_daily_rollup (no ids), because
// deleting a chat empties redirect_event.chat_id and the metrics_daily view could no longer count it.

import { sql } from 'kysely';
import type { Db } from '../db/client';
import { log } from '../log';

export const RETENTION_DAYS = 30;

export const purgeOldRows = async (db: Db, at: Date): Promise<{ sessions: number; chats: number; deviceDays: number }> =>
  db.transaction().execute(async (trx) => {
    const iso = at.toISOString();
    // Whole IST days before the cutoff day: their rows go now, so their numbers are kept first. GREATEST keeps a
    // day's numbers if the job runs again after the rows are gone.
    await sql`
      WITH chats AS (
        SELECT app_today(started_at) AS day, count(*) AS n FROM chat WHERE turn_count >= 1 GROUP BY 1
      ), clicked AS (
        SELECT app_today(e.at) AS day, count(DISTINCT e.chat_id) AS chats_with_click, count(*) AS chat_clicks
        FROM redirect_counted e WHERE e.source = 'chat' AND e.chat_id IS NOT NULL GROUP BY 1
      )
      INSERT INTO metrics_daily_rollup (day, chats, chats_with_click, chat_clicks)
      SELECT d.day, coalesce(c.n, 0), coalesce(k.chats_with_click, 0), coalesce(k.chat_clicks, 0)
      FROM (SELECT day FROM chats UNION SELECT day FROM clicked) d
      LEFT JOIN chats c USING (day) LEFT JOIN clicked k USING (day)
      WHERE d.day < (app_today(${iso}::timestamptz) - ${RETENTION_DAYS}::int)
      ON CONFLICT (day) DO UPDATE SET
        chats = GREATEST(metrics_daily_rollup.chats, excluded.chats),
        chats_with_click = GREATEST(metrics_daily_rollup.chats_with_click, excluded.chats_with_click),
        chat_clicks = GREATEST(metrics_daily_rollup.chat_clicks, excluded.chat_clicks)`.execute(trx);
    const cutoffDay = sql`(app_today(${iso}::timestamptz) - ${RETENTION_DAYS}::int)`;
    const chats = await sql`DELETE FROM chat WHERE app_today(started_at) < ${cutoffDay}`.execute(trx);
    const sessions = await sql`
      DELETE FROM session s WHERE app_today(s.started_at) < ${cutoffDay}
        AND NOT EXISTS (SELECT 1 FROM chat c WHERE c.session_id = s.id)`.execute(trx);
    const deviceDays = await sql`DELETE FROM guest_device_day WHERE day < ${cutoffDay}`.execute(trx);
    const counts = {
      sessions: Number(sessions.numAffectedRows ?? 0),
      chats: Number(chats.numAffectedRows ?? 0),
      deviceDays: Number(deviceDays.numAffectedRows ?? 0)
    };
    log.info('jobs/retention', 'purged', counts);
    return counts;
  });
