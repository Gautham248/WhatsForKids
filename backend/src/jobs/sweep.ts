// catalogue.sweep (nightly, 01:00 IST): persists what visibility already hides. Every published product that is no
// longer visible is suspended with its reason (sweep_catalogue_at, plan 4.5). Suspending more than 10% of the
// published catalogue in one night raises an alert (plan 11.6): usually a lapsed brand authorisation or a bad import.

import { sql } from 'kysely';
import type { Db } from '../db/client';
import { log } from '../log';

export const SWEEP_ALERT_SHARE = 0.1;

export type SweepResult = { published: number; suspended: number; alert: boolean };

export const sweepCatalogue = async (db: Db, at: Date): Promise<SweepResult> =>
  db.transaction().execute(async (trx) => {
    const published = Number(
      (await sql<{ n: string }>`SELECT count(*) AS n FROM product WHERE status = 'published'`.execute(trx)).rows[0]?.n ?? 0
    );
    const { rows } = await sql<{ suspended_id: string }>`SELECT suspended_id FROM sweep_catalogue_at(${at.toISOString()}::timestamptz)`.execute(trx);
    const alert = published > 0 && rows.length / published > SWEEP_ALERT_SHARE;
    log.info('jobs/sweep', 'swept', { published, suspended: rows.length });
    if (alert) log.info('jobs/sweep', 'sweep_alert', { published, suspended: rows.length });
    return { published, suspended: rows.length, alert };
  });
