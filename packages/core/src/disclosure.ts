// The standard commercial disclosure for each purchase-route kind (hard constraint: every route carries honest
// wording). Moved here from demo-data/seed.ts, which re-exports it, so the admin editor can offer the same wording
// without importing the demo catalogue. Staff may reword it; the publish gate checks that a disclosure exists.

import type { RouteKind } from "./types";

export const disclosureFor = (kind: RouteKind, brand: string) =>
  kind === "affiliate"
    ? `We may earn a commission if you buy from ${brand} through this link. It does not change the price you pay.`
    : kind === "referral"
      ? `${brand} pays us a small referral fee when you click through to their site. It does not change the price you pay.`
      : kind === "direct"
        ? `We have a direct arrangement with ${brand}. It does not change the price you pay.`
        : `We have no commercial arrangement with ${brand}. We earn nothing if you buy.`;
