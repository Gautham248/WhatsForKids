// ops_setting, read at most every 10 s per process (plan 6.2 step 6). Admin changes take effect within that time.

import type { Db } from '../db/client';

export type OpsSettings = {
  guestChatCap: number;
  userChatCap: number;
  pillTapCap: number;
  guestDailyCap: number;
  limitSpecific: number;
  limitVague: number;
  sponsoredOn: boolean;
  llmDisabled: boolean;
  usdInrRate: number;
};

export const OPS_TTL_MS = 10_000;

export const readOpsSettings = async (db: Db): Promise<OpsSettings> => {
  const o = await db.selectFrom('ops_setting').selectAll().executeTakeFirstOrThrow();
  return {
    guestChatCap: o.guest_chat_cap,
    userChatCap: o.user_chat_cap,
    pillTapCap: o.pill_tap_cap,
    guestDailyCap: o.guest_daily_cap,
    limitSpecific: o.limit_specific,
    limitVague: o.limit_vague,
    sponsoredOn: o.sponsored_on,
    llmDisabled: o.llm_disabled,
    usdInrRate: Number(o.usd_inr_rate)
  };
};

export const cachedOpsSettings = (db: Db, { ttlMs = OPS_TTL_MS, now = () => Date.now() }: { ttlMs?: number; now?: () => number } = {}) => {
  let cached: { at: number; value: Promise<OpsSettings> } | undefined;
  return {
    get: () => {
      const t = now();
      if (!cached || t - cached.at >= ttlMs) {
        const value = readOpsSettings(db);
        cached = { at: t, value };
        // A failed read is not cached.
        value.catch(() => {
          if (cached?.value === value) cached = undefined;
        });
      }
      return cached.value;
    }
  };
};
