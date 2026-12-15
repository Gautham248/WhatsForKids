// Copy a parent reads, written in the product editor (plans/m2-plan.md 3.1 and 3.2, task M2-T06b): editorial profile
// drafts and reason lines. Staff write drafts only; approving a profile or a line is M2-T08 (four-eyes), so nothing
// here sets approved_by or approved_at, and an approved line or version is never changed here.
//
// The edit-time claim warning (plan 3.2, finding F16): every save answers with the restricted claims its text asserts
// and which of them have no current evidence, so the curator sees it at once instead of at the nightly sweep. The
// claims come from the SQL function claims_in_texts() (the one that sets product.asserted_claims) and the evidence
// from the evidence_current view: there is no TypeScript copy of either rule.

import { sql, type Transaction } from 'kysely';
import { writeAudit } from '../audit';
import type { Staff } from '../auth/require-staff';
import type { Db } from '../db/client';
import type { ClaimType, DB, ReasonTag } from '../db/types';

export type Point = { title: string; body: string };
export type PlayIdea = { title: string; prompt: string };
export type ProfileFields = { intro: string; whyPicked: string; points: Point[]; playIdeas: PlayIdea[]; playSource: 'product' | 'type'; bestForBand: string | null };
export type ProfileVersion = ProfileFields & { version: number; state: 'approved' | 'draft'; draftedBy: string; approvedAt: string | null };
/** What a text asserts, and which of those claims have no current evidence record for the product. */
export type Claims = { asserted: ClaimType[]; missing: ClaimType[] };
export type ReasonRow = { id: string; tag: ReasonTag; interest: string | null; text: string; approved: boolean; claims: Claims };

type Executor = Db | Transaction<DB>;

/**
 * Claims for a product's page if its texts were `texts`, with the product's own material and short description. With
 * `lineOnly`, the texts are a card line on their own: no material, and the age claim every page makes is left out
 * (claims_in_texts always adds it), so only what the line itself says is reported.
 */
export const claimsFor = async (db: Executor, productId: string, texts: string[], lineOnly = false): Promise<Claims> => {
  const { rows } = await sql<{ asserted: ClaimType[]; missing: ClaimType[] }>`
    WITH c AS (
      SELECT unnest(claims_in_texts(
        CASE WHEN ${lineOnly}::boolean THEN '' ELSE p.material END,
        CASE WHEN ${lineOnly}::boolean THEN ${texts}::text[] ELSE ARRAY[p.short_description] || ${texts}::text[] END)) AS claim
      FROM product p WHERE p.id = ${productId}::uuid
    ), shown AS (SELECT claim FROM c WHERE NOT ${lineOnly}::boolean OR claim <> 'age_suitability')
    SELECT coalesce(array_agg(claim::text ORDER BY claim), '{}') AS asserted,
           coalesce(array_agg(claim::text ORDER BY claim) FILTER (
             WHERE NOT EXISTS (SELECT 1 FROM evidence_current e WHERE e.product_id = ${productId}::uuid AND e.claim_type = shown.claim)), '{}') AS missing
    FROM shown`.execute(db);
  return rows[0] ?? { asserted: [], missing: [] };
};

/** A profile's texts as page_texts() joins them (a point or play idea is its title and body or prompt, space-joined). */
const profileTexts = (p: Pick<ProfileFields, 'intro' | 'whyPicked' | 'points' | 'playIdeas'>) => [
  p.intro,
  p.whyPicked,
  ...p.points.map((x) => `${x.title} ${x.body}`),
  ...p.playIdeas.map((x) => `${x.title} ${x.prompt}`)
];

type ProfileRow = {
  version: number;
  state: 'approved' | 'draft';
  intro: string;
  why_picked: string;
  points: unknown;
  play_ideas: unknown;
  play_source: string;
  best_for_band: string | null;
  drafted_by: string;
  approved_at: string | null;
};
const asPoints = (v: unknown): Point[] =>
  Array.isArray(v) ? v.map((x: { title?: unknown; body?: unknown }) => ({ title: String(x?.title ?? ''), body: String(x?.body ?? '') })) : [];
const asIdeas = (v: unknown): PlayIdea[] =>
  Array.isArray(v) ? v.map((x: { title?: unknown; prompt?: unknown }) => ({ title: String(x?.title ?? ''), prompt: String(x?.prompt ?? '') })) : [];
const toVersion = (r: ProfileRow): ProfileVersion => ({
  version: r.version,
  state: r.state,
  intro: r.intro,
  whyPicked: r.why_picked,
  points: asPoints(r.points),
  playIdeas: asIdeas(r.play_ideas),
  playSource: r.play_source === 'product' ? 'product' : 'type',
  bestForBand: r.best_for_band,
  draftedBy: r.drafted_by,
  approvedAt: r.approved_at
});

const profileRows = (db: Executor, productId: string) =>
  db
    .selectFrom('editorial_profile')
    .select(['version', 'state', 'intro', 'why_picked', 'points', 'play_ideas', 'play_source', 'best_for_band', 'drafted_by', sql<string | null>`approved_at::text`.as('approved_at')])
    .where('product_id', '=', productId)
    .orderBy('version', 'desc');

export type CopyData = {
  /** The latest approved version: what parents read. */
  approved: ProfileVersion | null;
  /** The newest version if it is a draft (newer than any approved one), else null. */
  draft: ProfileVersion | null;
  /** Claims of the page as parents see it now (product.asserted_claims) and of the page if the draft were approved. */
  pageClaims: Claims;
  draftClaims: Claims | null;
  reasons: ReasonRow[];
  bands: { slug: string; name: string }[];
};

export const loadCopy = async (db: Db, productId: string): Promise<CopyData> => {
  const versions = (await profileRows(db, productId).execute()).map((r) => toVersion(r as ProfileRow));
  const approved = versions.find((v) => v.state === 'approved') ?? null;
  const newest = versions[0];
  const draft = newest && newest.state === 'draft' ? newest : null;
  const { rows: page } = await sql<Claims>`
    SELECT p.asserted_claims::text[] AS asserted, missing_evidence(p.id)::text[] AS missing FROM product p WHERE p.id = ${productId}::uuid`.execute(db);
  const lines = await db
    .selectFrom('reason_line')
    .select(['id', 'tag', 'interest_slug', 'text', sql<boolean>`approved_at IS NOT NULL`.as('approved')])
    .where('product_id', '=', productId)
    .orderBy(sql`approved_at IS NULL`)
    .orderBy('tag')
    .orderBy('id')
    .execute();
  const reasons = await Promise.all(
    lines.map(async (l) => ({ id: l.id, tag: l.tag, interest: l.interest_slug, text: l.text, approved: l.approved, claims: await claimsFor(db, productId, [l.text], true) }))
  );
  return {
    approved,
    draft,
    pageClaims: page[0] ?? { asserted: [], missing: [] },
    draftClaims: draft ? await claimsFor(db, productId, profileTexts(draft)) : null,
    reasons,
    bands: await db.selectFrom('age_band').select(['slug', 'label as name']).orderBy('min_months').execute()
  };
};

export type DraftResult = { ok: true; version: number; changed: boolean; claims: Claims } | { ok: false; code: 'not_found' | 'bad_request' };

const SECTIONS = ['intro', 'whyPicked', 'points', 'playIdeas', 'playSource', 'bestForBand'] as const;

/**
 * Saves the profile draft: updates the newest version if it is a draft, otherwise starts the next version as a draft
 * (an approved version is never edited). Every section is labelled "Curator" (plan 3.2: a model draft would be
 * labelled "AI draft"; M2 has none). One audit row; an unchanged draft writes nothing.
 */
export const saveProfileDraft = async (db: Db, staff: Staff, productId: string, input: ProfileFields): Promise<DraftResult> =>
  db.transaction().execute(async (trx) => {
    const product = await trx.selectFrom('product').select('id').where('id', '=', productId).forUpdate().executeTakeFirst();
    if (!product) return { ok: false, code: 'not_found' } as const;
    if (input.bestForBand !== null && !(await trx.selectFrom('age_band').select('slug').where('slug', '=', input.bestForBand).executeTakeFirst())) {
      return { ok: false, code: 'bad_request' } as const;
    }
    const newest = await profileRows(trx, productId).limit(1).executeTakeFirst();
    const current = newest ? toVersion(newest as ProfileRow) : null;
    const claims = await claimsFor(trx, productId, profileTexts(input));
    const changedSections = current ? SECTIONS.filter((k) => JSON.stringify(current[k]) !== JSON.stringify(input[k])) : [...SECTIONS];
    if (current?.state === 'draft' && changedSections.length === 0) return { ok: true, version: current.version, changed: false, claims } as const;

    const values = {
      intro: input.intro,
      why_picked: input.whyPicked,
      points: JSON.stringify(input.points),
      play_ideas: JSON.stringify(input.playIdeas),
      play_source: input.playSource,
      best_for_band: input.bestForBand,
      drafted_by: staff.userId,
      source_labels: JSON.stringify(Object.fromEntries(SECTIONS.map((k) => [k, 'Curator'])))
    };
    let version: number;
    if (current?.state === 'draft') {
      version = current.version;
      await trx.updateTable('editorial_profile').set(values).where('product_id', '=', productId).where('version', '=', version).execute();
    } else {
      version = (current?.version ?? 0) + 1;
      await trx.insertInto('editorial_profile').values({ product_id: productId, version, state: 'draft', ...values }).execute();
    }
    await writeAudit(trx, {
      actorId: staff.userId,
      action: 'profile.draft',
      entity: 'product',
      entityId: productId,
      before: current?.state === 'draft' ? { version, ...Object.fromEntries(changedSections.map((k) => [k, current[k]])) } : null,
      after: { version, ...Object.fromEntries(changedSections.map((k) => [k, input[k]])), claims }
    });
    return { ok: true, version, changed: true, claims } as const;
  });

export type LineInput = { tag: ReasonTag; interest: string | null; text: string };
export type LineResult = { ok: true; id: string; changed: boolean; claims: Claims } | { ok: false; code: 'not_found' | 'bad_request' | 'line_approved' };

const knownInterest = async (trx: Transaction<DB>, input: LineInput) =>
  input.tag === 'interest'
    ? input.interest !== null && (await trx.selectFrom('interest_tag').select('slug').where('slug', '=', input.interest).executeTakeFirst()) !== undefined
    : input.interest === null;

/** Adds a reason line as a draft (not approved). One audit row. */
export const addLine = async (db: Db, staff: Staff, productId: string, input: LineInput): Promise<LineResult> =>
  db.transaction().execute(async (trx) => {
    const product = await trx.selectFrom('product').select('id').where('id', '=', productId).forUpdate().executeTakeFirst();
    if (!product) return { ok: false, code: 'not_found' } as const;
    if (!(await knownInterest(trx, input))) return { ok: false, code: 'bad_request' } as const;
    const { id } = await trx.insertInto('reason_line').values({ product_id: productId, tag: input.tag, interest_slug: input.interest, text: input.text }).returning('id').executeTakeFirstOrThrow();
    const claims = await claimsFor(trx, productId, [input.text], true);
    await writeAudit(trx, { actorId: staff.userId, action: 'reason_line.add', entity: 'product', entityId: productId, after: { line: id, ...input, claims } });
    return { ok: true, id, changed: true, claims } as const;
  });

/** The line, locked, if it belongs to the product; approved lines are refused (approval and its changes are T08). */
const draftLine = async (trx: Transaction<DB>, productId: string, lineId: string) => {
  const line = await trx
    .selectFrom('reason_line')
    .select(['id', 'tag', 'interest_slug', 'text', sql<boolean>`approved_at IS NOT NULL`.as('approved')])
    .where('id', '=', lineId)
    .where('product_id', '=', productId)
    .forUpdate()
    .executeTakeFirst();
  if (!line) return { ok: false, code: 'not_found' } as const;
  if (line.approved) return { ok: false, code: 'line_approved' } as const;
  return { ok: true, line } as const;
};

/** Edits a draft line. One audit row; an unchanged line writes nothing. */
export const editLine = async (db: Db, staff: Staff, productId: string, lineId: string, input: LineInput): Promise<LineResult> =>
  db.transaction().execute(async (trx) => {
    const found = await draftLine(trx, productId, lineId);
    if (!found.ok) return found;
    if (!(await knownInterest(trx, input))) return { ok: false, code: 'bad_request' } as const;
    const claims = await claimsFor(trx, productId, [input.text], true);
    const { line } = found;
    if (line.tag === input.tag && line.interest_slug === input.interest && line.text === input.text) return { ok: true, id: lineId, changed: false, claims } as const;
    await trx.updateTable('reason_line').set({ tag: input.tag, interest_slug: input.interest, text: input.text }).where('id', '=', lineId).execute();
    await writeAudit(trx, {
      actorId: staff.userId,
      action: 'reason_line.edit',
      entity: 'product',
      entityId: productId,
      before: { line: lineId, tag: line.tag, interest: line.interest_slug, text: line.text },
      after: { line: lineId, ...input, claims }
    });
    return { ok: true, id: lineId, changed: true, claims } as const;
  });

/** Deletes a draft line. One audit row. */
export const deleteLine = async (db: Db, staff: Staff, productId: string, lineId: string): Promise<{ ok: true } | { ok: false; code: 'not_found' | 'line_approved' }> =>
  db.transaction().execute(async (trx) => {
    const found = await draftLine(trx, productId, lineId);
    if (!found.ok) return found;
    await trx.deleteFrom('reason_line').where('id', '=', lineId).execute();
    const { line } = found;
    await writeAudit(trx, { actorId: staff.userId, action: 'reason_line.delete', entity: 'product', entityId: productId, before: { line: lineId, tag: line.tag, interest: line.interest_slug, text: line.text } });
    return { ok: true } as const;
  });
