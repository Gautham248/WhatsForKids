// SpendStore over Postgres (plan 6.4): model spend per IST day and month against ops_setting's caps. Alerts are
// raised once per period at 50, 80 and 100% (the unique key on spend_alert makes that hold under concurrency), and
// 100% of either cap turns the model off (ops_setting.llm_disabled), as the demo's recordSpend does.

import { sql } from 'kysely';
import type { SpendAlertRaised, SpendStore } from '@wfk/core/ports';
import type { Db } from '../db/client';

const PCTS = [50, 80, 100] as const;

const monthTotal = async (db: Db, day: string) => {
  const { rows } = await sql<{ paise: string }>`
    SELECT coalesce(sum(cost_paise), 0)::text AS paise FROM llm_usage
    WHERE day >= date_trunc('month', ${day}::date) AND day < date_trunc('month', ${day}::date) + interval '1 month'`.execute(db);
  return Number(rows[0]?.paise ?? 0);
};

const caps = async (db: Db) => {
  const ops = await db
    .selectFrom('ops_setting')
    .select(['llm_daily_cap_paise', 'llm_monthly_paise', 'llm_disabled'])
    .executeTakeFirstOrThrow();
  return { dayCapPaise: Number(ops.llm_daily_cap_paise), monthCapPaise: Number(ops.llm_monthly_paise), disabled: ops.llm_disabled };
};

export const pgSpendStore = (db: Db): SpendStore => ({
  state: async (day) => {
    const today = await db.selectFrom('llm_usage').select('cost_paise').where('day', '=', day).executeTakeFirst();
    return { dayPaise: Number(today?.cost_paise ?? 0), monthPaise: await monthTotal(db, day), ...(await caps(db)) };
  },

  add: async (day, tokensIn, tokensOut, costPaise) => {
    const paise = Math.max(0, Math.round(costPaise));
    const row = await db
      .insertInto('llm_usage')
      .values({ day, calls: 1, tokens_in: tokensIn, tokens_out: tokensOut, cost_paise: paise })
      .onConflict((oc) =>
        oc.column('day').doUpdateSet({
          calls: sql`llm_usage.calls + 1`,
          tokens_in: sql`llm_usage.tokens_in + ${tokensIn}`,
          tokens_out: sql`llm_usage.tokens_out + ${tokensOut}`,
          cost_paise: sql`llm_usage.cost_paise + ${paise}`
        })
      )
      .returning('cost_paise')
      .executeTakeFirstOrThrow();
    const spent = { day: Number(row.cost_paise), month: await monthTotal(db, day) };
    const { dayCapPaise, monthCapPaise } = await caps(db);
    const periods = [
      { scope: 'day' as const, period: day, spent: spent.day, cap: dayCapPaise },
      { scope: 'month' as const, period: day.slice(0, 7), spent: spent.month, cap: monthCapPaise }
    ];
    const alerts: SpendAlertRaised[] = [];
    for (const p of periods) {
      if (!(p.cap > 0)) continue;
      for (const pct of PCTS) {
        if (p.spent * 100 < p.cap * pct) continue;
        const raised = await db
          .insertInto('spend_alert')
          .values({ scope: p.scope, period: p.period, pct, spent_paise: p.spent, cap_paise: p.cap })
          .onConflict((oc) => oc.columns(['scope', 'period', 'pct']).doNothing())
          .returning('id')
          .executeTakeFirst();
        if (raised) alerts.push({ scope: p.scope, pct });
      }
    }
    if (alerts.some((a) => a.pct === 100)) await db.updateTable('ops_setting').set({ llm_disabled: true }).execute();
    return { alerts };
  }
});
