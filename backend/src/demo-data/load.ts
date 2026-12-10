// Loads the demo's Data (hand-made plus synthetic catalogue) into Postgres: dev, CI and staging only (plan 5.3).
//
// Ids: demo ids are sorted with the same ordinal compare core uses for tie-breaks, and the product at position n gets
// the uuid 00000000-0000-4000-8000-<n as 12 hex digits>, so uuid order equals demo-id order. Brands, evidence and
// reason lines get their own prefix (00000001-, 00000002-, 00000003-). product.legacy_ref keeps the demo id.
//
// Publishing never bypasses the gate trigger. Each product that is published in the demo is inserted as
// 'discovered', given whatever the gate needs to pass today (temporary authorisation expiry, photo, evidence),
// published through the trigger, and then put back to its real values. The report lists every temporary used.

import { compareIds } from '@wfk/core/clock';
import type { ClaimType, Data, Product } from '@wfk/core/types';
import { sql, type Transaction } from 'kysely';
import type { Db } from '../db/client';
import type { DB } from '../db/types';

type Trx = Transaction<DB>;

export type LoadReport = {
  rows: Record<string, number>;
  /** Demo products not loaded, with the reason (their brand is not on file, so a foreign key forbids them). */
  skipped: { legacyRef: string; why: string }[];
  /** Published demo products that needed temporary values to pass the gate today, and which ones. */
  publishedWith: { legacyRef: string; temporary: string[] }[];
};

export const ID_KIND = { product: 0, brand: 1, evidence: 2, reason: 3 } as const;
const LOADABLE_ENVS = ['dev', 'ci', 'staging'];
const COUNTED_TABLES = [
  'app_user',
  'asset',
  'brand',
  'brand_authorisation',
  'product',
  'product_interest',
  'editorial_profile',
  'reason_line',
  'purchase_route',
  'evidence',
  'product_status_log'
] as const;

/** Order-preserving uuid for the item at 1-based position `n` among its kind. */
export const demoUuid = (kind: number, n: number) =>
  `${kind.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

/** Demo id -> uuid for one kind, exactly as the loader assigns them. */
export const idMap = (ids: string[], kind: number) =>
  new Map([...ids].sort(compareIds).map((id, i) => [id, demoUuid(kind, i + 1)]));

/** A demo calendar day as the start of that day in India, so app_today() gives the same day back. */
const istStart = (day: string) => `${day.slice(0, 10)}T00:00:00+05:30`;

const lookup = (map: Map<string, string>, id: string, what: string) => {
  const uuid = map.get(id);
  if (!uuid) throw new Error(`no ${what} uuid for "${id}"`);
  return uuid;
};

const assertLoadable = async (trx: Trx) => {
  const env = (await trx.selectFrom('deployment_env').select('env').executeTakeFirst())?.env;
  if (!env || !LOADABLE_ENVS.includes(env)) {
    throw new Error(`refusing to load demo data into a ${env ?? 'unnamed'} database (allowed: ${LOADABLE_ENVS.join(', ')})`);
  }
  const { n } = await trx
    .selectFrom('product')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  const { b } = await trx
    .selectFrom('brand')
    .select((eb) => eb.fn.countAll<string>().as('b'))
    .executeTakeFirstOrThrow();
  if (Number(n) > 0 || Number(b) > 0) {
    throw new Error('the catalogue is not empty; load demo data only into a freshly migrated database');
  }
};

const insertAsset = async (trx: Trx, kind: 'evidence_pdf' | 'photo' | 'authorisation', key: string, mime: string) =>
  (
    await trx
      .insertInto('asset')
      .values({ kind, storage_key: key, mime, bytes: 0, sha256: 'demo' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;

const productRow = (p: Product, brandId: string, photoId: string | null, uuid: string) => ({
  id: uuid,
  brand_id: brandId,
  source_url: p.sourceUrl,
  name: p.name,
  price_paise: Math.round(p.price * 100),
  price_as_of: p.priceAsOf.slice(0, 10),
  photo_asset_id: photoId,
  category_slug: p.category,
  age_min_months: p.ageMin,
  age_max_months: p.ageMax,
  material: p.material,
  pieces: p.pieces,
  availability_note: p.availability,
  cleaning: p.cleaning,
  short_description: p.shortDesc,
  giftable: p.giftable,
  curator_boost: p.boost,
  personalisation_note: p.personalisation ?? null,
  sponsored_until: p.sponsored?.until.slice(0, 10) ?? null,
  // Published products go in as 'discovered' and are published through the gate afterwards.
  status: p.status === 'published' ? ('discovered' as const) : p.status,
  suspended_reason: p.suspendedReason ?? null,
  last_checked_at: istStart(p.lastCheckedAt),
  synthetic: p.synthetic === true,
  legacy_ref: p.id
});

/**
 * Publishes one product through the gate trigger. Anything the gate would refuse today is made to pass with a
 * temporary value, and every temporary value is removed again afterwards. Returns the temporaries used.
 */
const publishThroughGate = async (trx: Trx, productId: string, brandId: string, legacyRef: string) => {
  const temporary: string[] = [];
  const today = sql<string>`app_today(now())`;

  const expired = await trx
    .selectFrom('brand_authorisation')
    .select(['id', 'expires_on'])
    .where('brand_id', '=', brandId)
    .where('expires_on', '<', today)
    .execute();
  if (expired.length) {
    temporary.push('authorisation');
    await trx.updateTable('brand_authorisation').set({ expires_on: '9999-12-31' }).where('brand_id', '=', brandId).execute();
  }

  const { photo_asset_id: photo } = await trx
    .selectFrom('product')
    .select('photo_asset_id')
    .where('id', '=', productId)
    .executeTakeFirstOrThrow();
  let tempPhoto: string | null = null;
  if (!photo) {
    temporary.push('photo');
    tempPhoto = await insertAsset(trx, 'photo', `demo/temporary/${legacyRef}.jpg`, 'image/jpeg');
    await trx.updateTable('product').set({ photo_asset_id: tempPhoto }).where('id', '=', productId).execute();
  }

  const missing = await sql<{ claim: ClaimType }>`SELECT unnest(missing_evidence_at(${productId}::uuid, now()))::text AS claim`.execute(trx);
  const tempEvidence: string[] = [];
  if (missing.rows.length) {
    const approver = await trx.selectFrom('app_user').select('id').where('google_sub', '=', 'demo-approver').executeTakeFirstOrThrow();
    for (const { claim } of missing.rows) {
      temporary.push(`evidence:${claim}`);
      const row = await trx
        .insertInto('evidence')
        .values({
          product_id: productId,
          claim_type: claim,
          claim_text: 'Temporary record used only while loading demo data',
          issued_on: sql<string>`app_today(now())`,
          approver_id: approver.id,
          approved_at: sql<Date>`now()`,
          status: 'approved'
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      tempEvidence.push(row.id);
    }
  }

  try {
    await trx.updateTable('product').set({ status: 'published' }).where('id', '=', productId).execute();
  } catch (err) {
    throw new Error(`publishing ${legacyRef} failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  for (const e of expired) {
    await trx.updateTable('brand_authorisation').set({ expires_on: e.expires_on }).where('id', '=', e.id).execute();
  }
  if (tempPhoto) {
    await trx.updateTable('product').set({ photo_asset_id: null }).where('id', '=', productId).execute();
    await trx.deleteFrom('asset').where('id', '=', tempPhoto).execute();
  }
  if (tempEvidence.length) await trx.deleteFrom('evidence').where('id', 'in', tempEvidence).execute();
  return temporary;
};

const countRows = async (trx: Trx) => {
  const rows: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    const { n } = await trx
      .selectFrom(table)
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    rows[table] = Number(n);
  }
  return rows;
};

/** Loads `data` in one transaction. Throws (and loads nothing) on any error. */
export const loadDemoData = (db: Db, data: Data): Promise<LoadReport> =>
  db.transaction().execute(async (trx) => {
    await assertLoadable(trx);

    const approverId = (
      await trx
        .insertInto('app_user')
        .values({ google_sub: 'demo-approver', email: 'approver@demo.example', name: 'Client approver (demo)', role: 'approver' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const approvedAt = (day: string) => istStart(day);

    // Brands and their authorisation letters.
    const brandIds = idMap(
      data.brands.map((b) => b.id),
      ID_KIND.brand
    );
    for (const b of [...data.brands].sort((x, y) => compareIds(x.id, y.id))) {
      const id = lookup(brandIds, b.id, 'brand');
      await trx
        .insertInto('brand')
        .values({ id, name: b.name, url: b.url, platform: b.platform, terms: b.terms, synthetic: b.id.startsWith('b-syn-') })
        .execute();
      if (b.authorisation) {
        const doc = await insertAsset(trx, 'authorisation', `demo/authorisation/${b.id}/${b.authorisation.doc}`, 'application/pdf');
        await trx
          .insertInto('brand_authorisation')
          .values({
            brand_id: id,
            document_asset_id: doc,
            granted_on: b.authorisation.grantedOn.slice(0, 10),
            expires_on: b.authorisation.expiresOn.slice(0, 10)
          })
          .execute();
      }
    }

    // Products. Those whose brand is not on file cannot exist in Postgres (foreign key); report them.
    const skipped: LoadReport['skipped'] = [];
    const loadable = data.products.filter((p) => {
      if (brandIds.has(p.brandId)) return true;
      skipped.push({ legacyRef: p.id, why: `brand ${p.brandId} is not on file` });
      return false;
    });
    const productIds = idMap(
      loadable.map((p) => p.id),
      ID_KIND.product
    );
    const loaded = [...loadable].sort((x, y) => compareIds(x.id, y.id));
    for (const p of loaded) {
      const id = lookup(productIds, p.id, 'product');
      const photoId = (p.photo ?? '').trim() ? await insertAsset(trx, 'photo', `demo/photos/${p.id}.jpg`, 'image/jpeg') : null;
      await trx.insertInto('product').values(productRow(p, lookup(brandIds, p.brandId, 'brand'), photoId, id)).execute();
      if (p.interests.length) {
        await trx
          .insertInto('product_interest')
          .values(p.interests.map((slug) => ({ product_id: id, interest_slug: slug })))
          .execute();
      }
    }

    // Profiles (version 1), reason lines, routes and evidence of loaded products.
    for (const p of loaded) {
      const id = lookup(productIds, p.id, 'product');
      const profile = data.profiles[p.id];
      if (profile) {
        const approved = profile.state === 'approved';
        await trx
          .insertInto('editorial_profile')
          .values({
            product_id: id,
            version: 1,
            state: profile.state,
            intro: profile.intro,
            points: JSON.stringify(profile.points),
            play_ideas: JSON.stringify(profile.play),
            play_source: profile.playSource ?? 'product',
            why_picked: profile.why,
            drafted_by: profile.source,
            approved_by: approved ? approverId : null,
            approved_at: approved ? approvedAt(data.baseDate) : null
          })
          .execute();
      }
      const route = data.routes[p.id];
      if (route) {
        await trx
          .insertInto('purchase_route')
          .values({ product_id: id, url: route.url, kind: route.kind, disclosure_text: route.disclosure, status: route.status })
          .execute();
      }
    }

    const reasonIds = idMap(
      data.reasons.filter((r) => productIds.has(r.productId)).map((r) => r.id),
      ID_KIND.reason
    );
    for (const r of data.reasons.filter((x) => productIds.has(x.productId)).sort((x, y) => compareIds(x.id, y.id))) {
      await trx
        .insertInto('reason_line')
        .values({
          id: lookup(reasonIds, r.id, 'reason line'),
          product_id: lookup(productIds, r.productId, 'product'),
          tag: r.tag,
          interest_slug: r.interest ?? null,
          text: r.text,
          approved_by: r.approved ? approverId : null,
          approved_at: r.approved ? approvedAt(data.baseDate) : null
        })
        .execute();
    }

    const evidenceIds = idMap(
      data.evidence.filter((e) => productIds.has(e.productId)).map((e) => e.id),
      ID_KIND.evidence
    );
    for (const e of data.evidence.filter((x) => productIds.has(x.productId)).sort((x, y) => compareIds(x.id, y.id))) {
      const doc = await insertAsset(trx, 'evidence_pdf', `demo/evidence/${e.id}/${e.docName}`, 'application/pdf');
      const approved = e.status === 'approved';
      await trx
        .insertInto('evidence')
        .values({
          id: lookup(evidenceIds, e.id, 'evidence'),
          product_id: lookup(productIds, e.productId, 'product'),
          claim_type: e.type,
          claim_text: e.claimText,
          document_asset_id: doc,
          issued_on: e.issuedOn.slice(0, 10),
          expires_on: e.expiresOn?.slice(0, 10) ?? null,
          approver_id: approved ? approverId : null,
          approved_at: approved ? approvedAt(e.issuedOn) : null,
          status: e.status
        })
        .execute();
    }

    // Publish through the gate, one product at a time so a failure names the product.
    const publishedWith: LoadReport['publishedWith'] = [];
    for (const p of loaded.filter((x) => x.status === 'published')) {
      const temporary = await publishThroughGate(
        trx,
        lookup(productIds, p.id, 'product'),
        lookup(brandIds, p.brandId, 'brand'),
        p.id
      );
      if (temporary.length) publishedWith.push({ legacyRef: p.id, temporary });
    }

    // Status history. Actors are free strings in the demo; production stores a user id, so they are left out.
    const logged = data.statusLog.filter((l) => productIds.has(l.productId));
    for (const l of logged) {
      await trx
        .insertInto('product_status_log')
        .values({
          product_id: lookup(productIds, l.productId, 'product'),
          from_status: l.from,
          to_status: l.to,
          at: istStart(l.at),
          skipped_reason: l.skippedReason ?? null
        })
        .execute();
    }

    // Ops settings: caps and limits map one to one, rupees to paise. Demo-only switches are not stored.
    const ops = data.ops;
    await trx
      .updateTable('ops_setting')
      .set({
        limit_specific: ops.limitSpecific ?? 3,
        limit_vague: ops.limitVague ?? 6,
        guest_chat_cap: ops.guestCap,
        user_chat_cap: ops.userCap,
        guest_daily_cap: ops.guestDailyCap ?? 15,
        llm_daily_cap_paise: String(Math.round((ops.dailyCapRs ?? 25) * 100)),
        llm_monthly_paise: String(Math.round((ops.monthlyBudgetRs ?? 500) * 100)),
        llm_disabled: ops.llmDisabled,
        sponsored_on: ops.sponsoredOn ?? false,
        exposure_warn_pct: ops.exposureWarnPct ?? 50,
        min_per_cell: ops.minPerCell ?? 3
      })
      .execute();

    return { rows: await countRows(trx), skipped, publishedWith };
  });
