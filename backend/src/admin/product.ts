// The product editor's data and its writes (plans/m2-plan.md 3.1, task M2-T06a), ported from the demo's editor
// (apps/demo/app/admin/p/[id]/page.tsx). The gate is the rows of publish_gate() and "live" is membership of
// product_visible, both from SQL: nothing here re-checks a gate rule (hard constraint 4, PD7). Each write locks the
// product, changes only what differs, and writes one audit row in the same transaction; a write that changes nothing
// writes nothing. Publishing and unpublishing are stage moves (src/admin/stages.ts), not edits.

import { CURATION_MAX_INTERESTS } from '@wfk/core/csv';
import { disclosureFor } from '@wfk/core/disclosure';
import { sql, type Transaction } from 'kysely';
import { writeAudit } from '../audit';
import type { Staff } from '../auth/require-staff';
import type { Db } from '../db/client';
import type { DB, ProductStatus, RouteKind, RouteStatus } from '../db/types';

export type GateRow = { key: string; label: string; ok: boolean; detail: string };
export type VocabItem = { slug: string; name: string };
export type RouteFields = { kind: RouteKind; status: RouteStatus; url: string; disclosure: string };

/** The fields the details form edits, as the editor shows them (money in rupees, ages in months). */
export type ProductFields = {
  name: string;
  priceRs: number;
  ageMinMonths: number | null;
  ageMaxMonths: number | null;
  category: string | null;
  material: string;
  pieces: string;
  cleaning: string;
  availabilityNote: string;
  shortDescription: string;
  personalisationNote: string | null;
  giftable: boolean;
  sourceUrl: string;
  interests: string[];
  occasions: string[];
};

export type EditorData = {
  id: string;
  brandName: string;
  status: ProductStatus;
  synthetic: boolean;
  suspendedReason: string | null;
  priceAsOf: string;
  fields: ProductFields;
  route: RouteFields | null;
  gate: GateRow[];
  live: boolean;
  assertedClaims: string[];
  log: { at: string; from: ProductStatus | null; to: ProductStatus; who: string | null; reason: string | null; skippedReason: string | null }[];
  vocab: { categories: VocabItem[]; interests: VocabItem[]; occasions: VocabItem[] };
  /** The curation guide's limit; more is saved with a warning (finding M2F8). */
  maxInterests: number;
  /** The standard disclosure wording for each route kind, with this brand's name (staff may reword it). */
  standardDisclosure: Record<RouteKind, string>;
};

const ROUTE_KINDS: readonly RouteKind[] = ['affiliate', 'referral', 'direct', 'none'];

/** The gate rows of one product, exactly as publish_gate() returns them (the editor's gate view renders only these). */
export const gateRows = async (db: Db | Transaction<DB>, id: string): Promise<GateRow[]> =>
  (await sql<GateRow>`SELECT key, label, ok, detail FROM publish_gate(${id}::uuid)`.execute(db)).rows;

const vocab = async (db: Db, table: 'category' | 'interest_tag' | 'occasion'): Promise<VocabItem[]> =>
  db.selectFrom(table).select(['slug', 'name']).orderBy('name').execute();

/** The current purchase route: the active one, or else the product's other route (at most one is active). */
const currentRoute = (db: Db | Transaction<DB>, productId: string) =>
  db
    .selectFrom('purchase_route')
    .select(['id', 'kind', 'status', 'url', 'disclosure_text'])
    .where('product_id', '=', productId)
    .orderBy(sql`status = 'active'`, 'desc')
    .orderBy('id')
    .limit(1);

export const loadEditor = async (db: Db, id: string): Promise<EditorData | null> => {
  const p = await db
    .selectFrom('product as p')
    .innerJoin('brand as b', 'b.id', 'p.brand_id')
    .select([
      'p.id',
      'b.name as brand_name',
      'p.status',
      'p.synthetic',
      'p.suspended_reason',
      sql<string>`p.price_as_of::text`.as('price_as_of'),
      'p.name',
      sql<string>`p.price_paise::text`.as('price_paise'),
      'p.age_min_months',
      'p.age_max_months',
      'p.category_slug',
      'p.material',
      'p.pieces',
      'p.cleaning',
      'p.availability_note',
      'p.short_description',
      'p.personalisation_note',
      'p.giftable',
      'p.source_url',
      sql<string[]>`p.asserted_claims::text[]`.as('asserted_claims'),
      sql<boolean>`EXISTS (SELECT 1 FROM product_visible v WHERE v.id = p.id)`.as('live')
    ])
    .where('p.id', '=', id)
    .executeTakeFirst();
  if (!p) return null;
  const [interests, occasions, route, gate, log, categories, interestTags, occasionTags] = await Promise.all([
    db.selectFrom('product_interest').select('interest_slug').where('product_id', '=', id).orderBy('interest_slug').execute(),
    db.selectFrom('product_occasion').select('occasion_slug').where('product_id', '=', id).orderBy('occasion_slug').execute(),
    currentRoute(db, id).executeTakeFirst(),
    gateRows(db, id),
    db
      .selectFrom('product_status_log as l')
      .leftJoin('app_user as u', 'u.id', 'l.actor_id')
      .select([sql<string>`to_char(l.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')`.as('at'), 'l.from_status', 'l.to_status', 'u.email', 'l.reason', 'l.skipped_reason'])
      .where('l.product_id', '=', id)
      .orderBy('l.at', 'desc')
      .orderBy('l.id', 'desc')
      .limit(50)
      .execute(),
    vocab(db, 'category'),
    vocab(db, 'interest_tag'),
    vocab(db, 'occasion')
  ]);
  return {
    id: p.id,
    brandName: p.brand_name,
    status: p.status,
    synthetic: p.synthetic,
    suspendedReason: p.suspended_reason,
    priceAsOf: p.price_as_of,
    fields: {
      name: p.name,
      priceRs: Number(p.price_paise) / 100,
      ageMinMonths: p.age_min_months,
      ageMaxMonths: p.age_max_months,
      category: p.category_slug,
      material: p.material,
      pieces: p.pieces,
      cleaning: p.cleaning,
      availabilityNote: p.availability_note,
      shortDescription: p.short_description,
      personalisationNote: p.personalisation_note,
      giftable: p.giftable,
      sourceUrl: p.source_url,
      interests: interests.map((r) => r.interest_slug),
      occasions: occasions.map((r) => r.occasion_slug)
    },
    route: route ? { kind: route.kind, status: route.status, url: route.url, disclosure: route.disclosure_text } : null,
    gate,
    live: p.live,
    assertedClaims: p.asserted_claims,
    log: log.map((l) => ({ at: l.at, from: l.from_status, to: l.to_status, who: l.email, reason: l.reason, skippedReason: l.skipped_reason })),
    vocab: { categories, interests: interestTags, occasions: occasionTags },
    maxInterests: CURATION_MAX_INTERESTS,
    standardDisclosure: Object.fromEntries(ROUTE_KINDS.map((k) => [k, disclosureFor(k, p.brand_name)])) as Record<RouteKind, string>
  };
};

export type EditWarning = 'many_interests';
export type EditResult =
  | { ok: true; changed: string[]; warnings: EditWarning[] }
  | { ok: false; code: 'not_found' | 'bad_request' | 'source_url_taken' };

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Column for each scalar field the form edits; interests and occasions are their own tables. */
const COLUMNS = {
  name: 'name',
  ageMinMonths: 'age_min_months',
  ageMaxMonths: 'age_max_months',
  category: 'category_slug',
  material: 'material',
  pieces: 'pieces',
  cleaning: 'cleaning',
  availabilityNote: 'availability_note',
  shortDescription: 'short_description',
  personalisationNote: 'personalisation_note',
  giftable: 'giftable',
  sourceUrl: 'source_url'
} as const satisfies Partial<Record<keyof ProductFields, string>>;

const isUniqueViolation = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

/** Thrown to roll the transaction back when the source URL belongs to another product; never leaves this module. */
class SourceUrlTaken extends Error {}

/**
 * Saves the details form: product columns, interests and occasions. Unknown vocabulary is refused (nothing written).
 * More than CURATION_MAX_INTERESTS interests is saved with a warning, as the importer does (plan 3.5, finding M2F8).
 */
const saveDetails = async (trx: Transaction<DB>, staff: Staff, id: string, input: ProductFields): Promise<EditResult> => {
  const before = await trx
    .selectFrom('product')
    .select(['name', 'price_paise', 'age_min_months', 'age_max_months', 'category_slug', 'material', 'pieces', 'cleaning', 'availability_note', 'short_description', 'personalisation_note', 'giftable', 'source_url'])
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!before) return { ok: false, code: 'not_found' };

  const known = async (table: 'category' | 'interest_tag' | 'occasion', slugs: string[]) =>
    slugs.length === 0 || (await trx.selectFrom(table).select('slug').where('slug', 'in', slugs).execute()).length === new Set(slugs).size;
  if (!(await known('category', input.category === null ? [] : [input.category])) || !(await known('interest_tag', input.interests)) || !(await known('occasion', input.occasions))) {
    return { ok: false, code: 'bad_request' };
  }

  const beforeOut: Record<string, unknown> = {};
  const afterOut: Record<string, unknown> = {};
  const set: Record<string, unknown> = {};
  for (const [field, column] of Object.entries(COLUMNS) as [keyof typeof COLUMNS, (typeof COLUMNS)[keyof typeof COLUMNS]][]) {
    const now = before[column];
    const next = input[field];
    if (now === next) continue;
    beforeOut[field] = now;
    afterOut[field] = next;
    set[column] = next;
  }
  const paise = Math.round(input.priceRs * 100);
  if (Number(before.price_paise) !== paise) {
    beforeOut.priceRs = Number(before.price_paise) / 100;
    afterOut.priceRs = input.priceRs;
    set.price_paise = paise;
    // A curator-entered price is as of today (the demo stamps price_as_of the same way).
    set.price_as_of = sql`app_today(now())`;
  }
  if (Object.keys(set).length > 0) {
    try {
      await trx.updateTable('product').set(set).where('id', '=', id).execute();
    } catch (err) {
      if (isUniqueViolation(err)) throw new SourceUrlTaken();
      throw err;
    }
  }

  const syncTags = async (table: 'product_interest' | 'product_occasion', column: 'interest_slug' | 'occasion_slug', key: 'interests' | 'occasions') => {
    const rows = (await trx.selectFrom(table).select(column).where('product_id', '=', id).execute()) as Record<typeof column, string>[];
    const now = rows.map((r) => r[column]).sort();
    const next = [...new Set(input[key])].sort();
    if (sameSet(now, next)) return;
    beforeOut[key] = now;
    afterOut[key] = next;
    const removed = now.filter((s) => !next.includes(s));
    const added = next.filter((s) => !now.includes(s));
    if (removed.length) await trx.deleteFrom(table).where('product_id', '=', id).where(column, 'in', removed).execute();
    if (added.length) await trx.insertInto(table).values(added.map((s) => ({ product_id: id, [column]: s }) as never)).execute();
  };
  await syncTags('product_interest', 'interest_slug', 'interests');
  await syncTags('product_occasion', 'occasion_slug', 'occasions');

  const changed = Object.keys(afterOut);
  if (changed.length > 0) {
    await writeAudit(trx, { actorId: staff.userId, action: 'product.update', entity: 'product', entityId: id, before: beforeOut, after: afterOut });
  }
  const warnings: EditWarning[] = new Set(input.interests).size > CURATION_MAX_INTERESTS ? ['many_interests'] : [];
  return { ok: true, changed, warnings };
};

export const saveDetailsInTransaction = async (db: Db, staff: Staff, id: string, input: ProductFields): Promise<EditResult> => {
  try {
    return await db.transaction().execute((trx) => saveDetails(trx, staff, id, input));
  } catch (err) {
    if (err instanceof SourceUrlTaken) return { ok: false, code: 'source_url_taken' };
    throw err;
  }
};

export type RouteResult = { ok: true; changed: boolean } | { ok: false; code: 'not_found' };

/**
 * Creates or updates the product's purchase route and its disclosure (one route per product; the database allows one
 * active route). The gate's "Active purchase route and disclosure" row reads the result; this does not judge it.
 */
export const saveRoute = async (db: Db, staff: Staff, productId: string, input: RouteFields): Promise<RouteResult> =>
  db.transaction().execute(async (trx) => {
    const product = await trx.selectFrom('product').select('id').where('id', '=', productId).forUpdate().executeTakeFirst();
    if (!product) return { ok: false, code: 'not_found' } as const;
    const route = await currentRoute(trx, productId).forUpdate().executeTakeFirst();
    const next = { kind: input.kind, status: input.status, url: input.url, disclosure_text: input.disclosure };
    if (route && route.kind === next.kind && route.status === next.status && route.url === next.url && route.disclosure_text === next.disclosure_text) {
      return { ok: true, changed: false } as const;
    }
    if (route) await trx.updateTable('purchase_route').set(next).where('id', '=', route.id).execute();
    else await trx.insertInto('purchase_route').values({ product_id: productId, ...next }).execute();
    await writeAudit(trx, {
      actorId: staff.userId,
      action: 'purchase_route.save',
      entity: 'product',
      entityId: productId,
      before: route ? { kind: route.kind, status: route.status, url: route.url, disclosure: route.disclosure_text } : null,
      after: input
    });
    return { ok: true, changed: true } as const;
  });
