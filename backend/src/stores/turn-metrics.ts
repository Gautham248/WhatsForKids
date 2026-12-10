// Turn counters on metrics_daily_rollup (plan 7.3): how typed turns were read, empty parses, searches with no match,
// failed model calls. Counts only, per IST day; incremented in the turn's own transaction.

import { sql } from 'kysely';
import type { TurnInfo } from '@wfk/core/chat';
import type { Db } from '../db/client';

export type TurnCounts = {
  turns_rules: number;
  turns_model: number;
  turns_zero_slot: number;
  turns_no_match: number;
  model_failures: number;
};

/** The counters one turn adds. A guard turn (a cap reached) counts nothing. */
export const turnCountsOf = (info: TurnInfo | undefined, modelFailed: boolean): TurnCounts => {
  const typed = info?.path === 'text-rules' || info?.path === 'text-llm';
  return {
    turns_rules: info?.path === 'text-rules' ? 1 : 0,
    turns_model: info?.path === 'text-llm' ? 1 : 0,
    turns_zero_slot: typed && Object.keys(info?.parsed ?? {}).length === 0 ? 1 : 0,
    turns_no_match: info?.result && info.result.ranked.length === 0 ? 1 : 0,
    model_failures: modelFailed ? 1 : 0
  };
};

export const addTurnCounts = async (db: Db, day: string, c: TurnCounts) => {
  if (!Object.values(c).some((n) => n > 0)) return;
  await db
    .insertInto('metrics_daily_rollup')
    .values({ day, ...c })
    .onConflict((oc) =>
      oc.column('day').doUpdateSet({
        turns_rules: sql`metrics_daily_rollup.turns_rules + excluded.turns_rules`,
        turns_model: sql`metrics_daily_rollup.turns_model + excluded.turns_model`,
        turns_zero_slot: sql`metrics_daily_rollup.turns_zero_slot + excluded.turns_zero_slot`,
        turns_no_match: sql`metrics_daily_rollup.turns_no_match + excluded.turns_no_match`,
        model_failures: sql`metrics_daily_rollup.model_failures + excluded.model_failures`
      })
    )
    .execute();
};
