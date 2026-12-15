// The pipeline board's data (plans/m2-plan.md 3.1, task M2-T05), read in one statement. The gate summary is the rows
// of publish_gate() and "live" is membership of the product_visible view, both computed by Postgres: the board shows
// what SQL says and never re-checks anything itself (hard constraint 4, PD7). Product fields only; no chat text.

import { sql } from 'kysely';
import type { Db } from '../db/client';
import type { ProductStatus } from '../db/types';

export type BoardRow = {
  id: string;
  name: string;
  brandName: string | null;
  category: string | null;
  priceRs: number;
  status: ProductStatus;
  synthetic: boolean;
  suspendedReason: string | null;
  gatePassed: number;
  gateTotal: number;
  /** Labels of the failing publish_gate() checks, as SQL words them. */
  gateFailing: string[];
  live: boolean;
  daysSinceCheck: number;
};

export const loadPipeline = async (db: Db): Promise<BoardRow[]> => {
  const { rows } = await sql<{
    id: string;
    name: string;
    brand_name: string | null;
    category_slug: string | null;
    price_paise: string;
    status: ProductStatus;
    synthetic: boolean;
    suspended_reason: string | null;
    gate_passed: number;
    gate_total: number;
    gate_failing: string[];
    live: boolean;
    days_since_check: number;
  }>`
    SELECT p.id, p.name, b.name AS brand_name, p.category_slug, p.price_paise::text, p.status, p.synthetic, p.suspended_reason,
           g.passed AS gate_passed, g.total AS gate_total, g.failing AS gate_failing,
           EXISTS (SELECT 1 FROM product_visible v WHERE v.id = p.id) AS live,
           app_today(now()) - app_today(p.last_checked_at) AS days_since_check
    FROM product p
    LEFT JOIN brand b ON b.id = p.brand_id
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE x.ok)::int AS passed, count(*)::int AS total,
             coalesce(array_agg(x.label ORDER BY x.key) FILTER (WHERE NOT x.ok), '{}') AS failing
      FROM publish_gate(p.id) x
    ) g
    ORDER BY p.name, p.id`.execute(db);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    brandName: r.brand_name,
    category: r.category_slug,
    priceRs: Number(r.price_paise) / 100,
    status: r.status,
    synthetic: r.synthetic,
    suspendedReason: r.suspended_reason,
    gatePassed: r.gate_passed,
    gateTotal: r.gate_total,
    gateFailing: r.gate_failing,
    live: r.live,
    daysSinceCheck: r.days_since_check
  }));
};
