// PgProductReader: one product page, only while the product is visible (plan 3.4). Hard constraint 3: "What we
// checked" lists only current evidence (evidence_current_at), so an expired record shows no line.

import type { ProductPage, ProductReader } from '@wfk/core/ports';
import type { EvidenceLine } from '@wfk/core/snapshot';
import type { ClaimType, RouteKind } from '@wfk/core/types';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Db } from '../db/client';
import { rupees } from './catalogue';

const uuid = z.uuid();

/** Photos are served by the backend's own image route; the storage key never reaches the browser. */
export const photoUrl = (assetId: string) => `/img/${assetId}`;

const pointsSchema = z.array(z.object({ title: z.string(), body: z.string() }));
const playSchema = z.array(z.object({ title: z.string(), prompt: z.string() }));
const labelsSchema = z.record(z.string(), z.string());

type PageRow = {
  id: string;
  name: string;
  brand_name: string;
  price_paise: number;
  price_as_of: string;
  photo_asset_id: string | null;
  age_min_months: number | null;
  age_max_months: number | null;
  category_slug: string | null;
  material: string;
  pieces: string;
  cleaning: string;
  availability_note: string;
  short_description: string;
  personalisation_note: string | null;
  intro: string | null;
  points: unknown;
  play_ideas: unknown;
  play_source: 'product' | 'type' | null;
  why_picked: string | null;
  source_labels: unknown;
  route_kind: RouteKind | null;
  disclosure_text: string | null;
};

/** Empty text is omitted, so a thin product hides the row instead of showing an empty one. */
const filled = (value: string | null): value is string => (value ?? '').trim() !== '';

const readPage = async (db: Db, id: string, at: Date): Promise<ProductPage | null> => {
  const instant = at.toISOString();
  // product_visible_at is an inlinable SQL function, so the id filter reaches the product primary key.
  const { rows } = await sql<PageRow>`
    SELECT p.id, p.name, b.name AS brand_name, p.price_paise, p.price_as_of::text AS price_as_of, p.photo_asset_id,
           p.age_min_months, p.age_max_months, p.category_slug, p.material, p.pieces, p.cleaning, p.availability_note,
           p.short_description, p.personalisation_note,
           e.intro, e.points, e.play_ideas, e.play_source, e.why_picked, e.source_labels,
           r.kind AS route_kind, r.disclosure_text
    FROM product_visible_at(${instant}::timestamptz) p
    JOIN brand b ON b.id = p.brand_id
    LEFT JOIN editorial_profile_current e ON e.product_id = p.id
    LEFT JOIN purchase_route r ON r.product_id = p.id AND r.status = 'active'
    WHERE p.id = ${id}::uuid`.execute(db);
  const p = rows[0];
  // Not visible, or missing what a page needs (cleared after publishing): treated as not found.
  if (
    !p ||
    p.photo_asset_id === null ||
    p.category_slug === null ||
    p.age_min_months === null ||
    p.age_max_months === null ||
    p.intro === null ||
    p.route_kind === null ||
    p.disclosure_text === null
  ) {
    return null;
  }

  const evidence = await sql<{ id: string; claim_type: ClaimType; claim_text: string; issued_on: string; expires_on: string | null }>`
    SELECT id, claim_type, claim_text, issued_on::text AS issued_on, expires_on::text AS expires_on
    FROM evidence_current_at(${instant}::timestamptz) WHERE product_id = ${id}::uuid ORDER BY claim_type, id`.execute(db);
  const whatWeChecked: EvidenceLine[] = evidence.rows.map((e) => ({
    id: e.id,
    productId: id,
    type: e.claim_type,
    claimText: e.claim_text,
    issuedOn: e.issued_on,
    expiresOn: e.expires_on
  }));

  return {
    id: p.id,
    name: p.name,
    brandName: p.brand_name,
    price: rupees(p.price_paise),
    priceAsOf: p.price_as_of,
    photoUrl: photoUrl(p.photo_asset_id),
    ageMin: p.age_min_months,
    ageMax: p.age_max_months,
    category: p.category_slug,
    ...(filled(p.material) ? { material: p.material } : {}),
    ...(filled(p.pieces) ? { pieces: p.pieces } : {}),
    ...(filled(p.cleaning) ? { cleaning: p.cleaning } : {}),
    ...(filled(p.availability_note) ? { availabilityNote: p.availability_note } : {}),
    shortDescription: p.short_description,
    ...(filled(p.personalisation_note) ? { personalisationNote: p.personalisation_note } : {}),
    profile: {
      intro: p.intro,
      points: pointsSchema.parse(p.points),
      playIdeas: playSchema.parse(p.play_ideas),
      playSource: p.play_source ?? 'type',
      whyPicked: p.why_picked ?? '',
      sourceLabels: labelsSchema.parse(p.source_labels)
    },
    whatWeChecked,
    route: { kind: p.route_kind, disclosure: p.disclosure_text }
  };
};

export const pgProductReader = (db: Db): ProductReader => ({
  page: async (id, at) => (uuid.safeParse(id).success ? readPage(db, id, at) : null)
});
