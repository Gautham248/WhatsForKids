// The catalogue as a chat turn sees it: only visible products, for one catalogue version and one day.
// The demo builds it from its in-memory Data (snapshotFromData). The backend builds the same shape from Postgres,
// where visibility is decided by SQL (product_visible_at). Search and the chat turn read only this, so both
// apps run the same ranking code on the same input.

import { Clock } from "./clock";
import { isCurrentOn, todayOf, visibility } from "./gate";
import { Data, Evidence, Ops, Product, ReasonLine } from "./types";

/** The product fields ranking reads. The demo's Product satisfies this as is. Prices are rupees. */
export type RankProduct = Pick<
  Product,
  "id" | "brandId" | "category" | "ageMin" | "ageMax" | "price" | "interests" | "giftable" | "boost" | "personalisation" | "sponsored"
>;

export type EvidenceLine = Pick<Evidence, "id" | "productId" | "type" | "claimText" | "issuedOn" | "expiresOn">;

export type CatalogueSnapshot = {
  /** Catalogue version: part of the ranking cache key. */
  version: number;
  /** YYYY-MM-DD in the deployment's time zone. */
  today: string;
  /** Visible products only, in catalogue order. */
  products: readonly RankProduct[];
  byId: ReadonlyMap<string, RankProduct>;
  /** Approved reason lines per product, in catalogue order. */
  reasons: ReadonlyMap<string, readonly ReasonLine[]>;
  /** Current evidence per product, in catalogue order. Certification answers read only this. */
  evidence: ReadonlyMap<string, readonly EvidenceLine[]>;
};

/** The settings that change what a search returns. */
export type SearchSettings = Pick<Ops, "limitSpecific" | "limitVague" | "sponsoredOn">;

const groupBy = <T extends { productId: string }>(rows: readonly T[], keep: (row: T) => boolean): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    if (!keep(row)) continue;
    const list = out.get(row.productId);
    if (list) list.push(row);
    else out.set(row.productId, [row]);
  }
  return out;
};

const EMPTY: readonly never[] = Object.freeze([]);

/** Build a snapshot from the demo's Data. Not memoised: demo tests change Data in place without a version bump. */
export const snapshotFromData = (d: Data, clock?: Clock): CatalogueSnapshot => {
  const today = todayOf(d, clock);
  const products = d.products.filter((p) => visibility(d, p, clock).visible);
  const visibleIds = new Set(products.map((p) => p.id));
  const reasons = groupBy(d.reasons, (r) => r.approved && visibleIds.has(r.productId));
  const evidence = groupBy(
    d.evidence,
    (e) => visibleIds.has(e.productId) && isCurrentOn(e, today),
  );
  return {
    version: d.ops.catalogueVersion,
    today,
    products,
    byId: new Map(products.map((p) => [p.id, p])),
    reasons,
    evidence,
  };
};

export const reasonsOf = (snap: CatalogueSnapshot, productId: string): readonly ReasonLine[] => snap.reasons.get(productId) ?? EMPTY;
export const evidenceOf = (snap: CatalogueSnapshot, productId: string): readonly EvidenceLine[] => snap.evidence.get(productId) ?? EMPTY;
