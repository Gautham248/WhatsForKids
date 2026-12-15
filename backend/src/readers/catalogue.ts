// PgCatalogueReader: the visible catalogue for one instant, as the CatalogueSnapshot core ranks over (plan 3.2, 4.6).
// Visibility is decided only by SQL (product_visible_at); this file only reads and reshapes.
//
// Every rule is a function of the India calendar day of the instant (app_today), so a snapshot is valid for a whole
// day and a catalogue version. The last snapshot is kept and reused while both are unchanged.

import { dayOf, PRODUCTION_TIME_ZONE } from '@wfk/core/clock';
import type { CatalogueReader } from '@wfk/core/ports';
import type { CatalogueSnapshot, EvidenceLine, RankProduct } from '@wfk/core/snapshot';
import type { ClaimType, ReasonLine } from '@wfk/core/types';
import { sql } from 'kysely';
import type { Db } from '../db/client';
import { log } from '../log';

/** Rupees from paise. Integer paise divided by 100 is exact for every price a product can have. */
export const rupees = (paise: number) => paise / 100;

const groupByProduct = <T extends { productId: string }>(rows: readonly T[]) => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.productId);
    if (list) list.push(row);
    else out.set(row.productId, [row]);
  }
  return out;
};

type ProductRow = {
  id: string;
  brand_id: string;
  category_slug: string;
  age_min_months: number;
  age_max_months: number;
  price_paise: number;
  giftable: boolean;
  curator_boost: number;
  personalisation_note: string | null;
  sponsored_until: string | null;
  interests: string[];
};

/**
 * The snapshot query (plan 4.6). Visible products whose category or age range was cleared after publishing are left
 * out: ranking cannot place them, and the product page treats them the same way.
 */
export const productsAt = (at: Date) => sql<ProductRow>`
  SELECT p.id, p.brand_id, p.category_slug, p.age_min_months, p.age_max_months, p.price_paise, p.giftable,
         p.curator_boost, p.personalisation_note, p.sponsored_until::text AS sponsored_until,
         COALESCE(array_agg(pi.interest_slug ORDER BY pi.interest_slug)
                  FILTER (WHERE pi.interest_slug IS NOT NULL), '{}') AS interests
  FROM product_visible_at(${at.toISOString()}::timestamptz) p
  LEFT JOIN product_interest pi ON pi.product_id = p.id
  WHERE p.category_slug IS NOT NULL AND p.age_min_months IS NOT NULL AND p.age_max_months IS NOT NULL
  GROUP BY p.id, p.brand_id, p.category_slug, p.age_min_months, p.age_max_months, p.price_paise, p.giftable,
           p.curator_boost, p.personalisation_note, p.sponsored_until
  ORDER BY p.id`;

type ReasonRow = { id: string; product_id: string; tag: ReasonLine['tag']; interest_slug: string | null; text: string };
type EvidenceRow = { id: string; product_id: string; claim_type: ClaimType; claim_text: string; issued_on: string; expires_on: string | null };

/** Approved reason lines of the given products (index reason_line_by_product). */
export const reasonsOf = (ids: string[]) => sql<ReasonRow>`
  SELECT id, product_id, tag, interest_slug, text FROM reason_line
  WHERE product_id = ANY(${ids}::uuid[]) AND approved_at IS NOT NULL
  ORDER BY product_id, id`;

/** Current evidence of the given products at the instant (index evidence_by_product). */
export const evidenceOf = (at: Date, ids: string[]) => sql<EvidenceRow>`
  SELECT id, product_id, claim_type, claim_text, issued_on::text AS issued_on, expires_on::text AS expires_on
  FROM evidence_current_at(${at.toISOString()}::timestamptz)
  WHERE product_id = ANY(${ids}::uuid[])
  ORDER BY product_id, id`;

const toRankProduct = (r: ProductRow): RankProduct => ({
  id: r.id,
  brandId: r.brand_id,
  category: r.category_slug,
  ageMin: r.age_min_months,
  ageMax: r.age_max_months,
  price: rupees(r.price_paise),
  interests: r.interests,
  giftable: r.giftable,
  boost: r.curator_boost,
  ...(r.personalisation_note !== null ? { personalisation: r.personalisation_note } : {}),
  ...(r.sponsored_until !== null ? { sponsored: { until: r.sponsored_until } } : {})
});

/** Reads one snapshot. The three queries run in one repeatable-read transaction, so they see one catalogue state. */
export const readSnapshot = (db: Db, at: Date): Promise<CatalogueSnapshot> =>
  db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute(async (trx) => {
      const head = await sql<{ version: string; today: string }>`
        SELECT version, app_today(${at.toISOString()}::timestamptz)::text AS today FROM catalogue_state`.execute(trx);
      const state = head.rows[0];
      if (!state) throw new Error('catalogue_state has no row');

      const products = (await productsAt(at).execute(trx)).rows.map(toRankProduct);
      const ids = products.map((p) => p.id);

      const reasonRows = ids.length ? (await reasonsOf(ids).execute(trx)).rows : [];
      const reasons: ReasonLine[] = reasonRows.map((r) => ({
        id: r.id,
        productId: r.product_id,
        tag: r.tag,
        ...(r.interest_slug !== null ? { interest: r.interest_slug } : {}),
        text: r.text,
        approved: true
      }));

      const evidenceRows = ids.length ? (await evidenceOf(at, ids).execute(trx)).rows : [];
      const evidence: EvidenceLine[] = evidenceRows.map((e) => ({
        id: e.id,
        productId: e.product_id,
        type: e.claim_type,
        claimText: e.claim_text,
        issuedOn: e.issued_on,
        expiresOn: e.expires_on
      }));

      return {
        version: Number(state.version),
        today: state.today,
        products,
        byId: new Map(products.map((p) => [p.id, p])),
        reasons: groupByProduct(reasons),
        evidence: groupByProduct(evidence)
      };
    });

/** How long a version read is trusted before asking the database again (plan 3.2). */
const VERSION_TTL_MS = 2_000;

/**
 * Caches the last snapshot by catalogue version and India day. `now` is injectable so tests control the version TTL.
 */
export const pgCatalogueReader = (db: Db, { now = () => Date.now() }: { now?: () => number } = {}): CatalogueReader => {
  let version: { value: number; readAt: number } | null = null;
  let cached: CatalogueSnapshot | null = null;
  let building: { key: string; promise: Promise<CatalogueSnapshot> } | null = null;

  const currentVersion = async () => {
    if (version && now() - version.readAt < VERSION_TTL_MS) return version.value;
    const row = await db.selectFrom('catalogue_state').select('version').executeTakeFirstOrThrow();
    version = { value: Number(row.version), readAt: now() };
    return version.value;
  };

  const snapshot = async (at: Date) => {
    const v = await currentVersion();
    // The same day app_today() gives (a schema test keeps the two equal), without a round trip.
    const today = dayOf(at, PRODUCTION_TIME_ZONE);
    if (cached && cached.version === v && cached.today === today) return cached;
    // Turns arriving while a rebuild for this version and day runs share it, so a bump costs one rebuild per process
    // (plan 11.8), not one per waiting request.
    const key = `${v}/${today}`;
    if (!building || building.key !== key) {
      const started = now();
      const promise = (async () => {
        try {
          const snap = await readSnapshot(db, at);
          cached = snap;
          log.info('catalogue', 'snapshot_built', { version: snap.version, products: snap.products.length, ms: now() - started });
          return snap;
        } finally {
          if (building?.key === key) building = null;
        }
      })();
      building = { key, promise };
    }
    return building.promise;
  };

  return { currentVersion, snapshot };
};
