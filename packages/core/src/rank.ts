// Retrieval and ranking. Deterministic ordinary code: filters, score, diversity, reason pick.
// No model is involved from here down.

import { compareIds } from "./clock";
import { overlapsBand, visibility } from "./gate";
import { slotKey } from "./parser";
import { CatalogueSnapshot, evidenceOf, RankProduct, reasonsOf, SearchSettings, snapshotFromData } from "./snapshot";
import { BAND_MONTHS, BANDS, Band, Data, ReasonLine, ReasonTag, Slots, CATEGORIES, resultLimit } from "./types";

export interface Scored {
  id: string;
  score: number;
  parts: Record<string, number>;
}
export interface Ranked extends Scored {
  reason?: ReasonLine;
  reasonWhy: string;
  sponsored?: boolean;
  backfill?: boolean; // over a diversity cap, added only because the capped list was short of the limit
}
export interface Relax {
  label: string;
  patch: "budget" | "category" | "personalisable";
  n: number;
}
export interface SearchResult {
  ranked: Ranked[];
  funnel: { label: string; n: number }[];
  cache: "HIT" | "MISS";
  key: string;
  limit: number;
  relax: Relax[];
  total: number;
}

/**
 * Every number used to score and serve results, in one place. PROVISIONAL: these values were set by hand
 * and have only been exercised on the synthetic catalogue (lib/synthetic.ts), not on real products.
 * scripts/ranking-eval.ts --compare shows what a different set would change.
 */
export interface RankWeights {
  category: number; // category match
  interest: number; // per matching interest
  ageFitMax: number; // age fit when band midpoint and product midpoint coincide
  ageFitDivisor: number; // minus 1 point per this many months between the midpoints
  priceFit: number; // round(price / cap * priceFit)
  gift: number; // recipient is gift and product is giftable
  alreadyShown: number; // serve-time, for ids already shown in this chat (negative)
  maxPerBrand: number; // diversity cap
  maxPerCategory: number; // diversity cap, only when the parent did not ask for a category
}
export const RANK_WEIGHTS: Readonly<RankWeights> = Object.freeze({
  category: 40,
  interest: 15,
  ageFitMax: 20,
  ageFitDivisor: 6,
  priceFit: 10,
  gift: 8,
  alreadyShown: -30,
  maxPerBrand: 2,
  maxPerCategory: 2,
});
const fingerprint = (w: RankWeights) => (Object.keys(RANK_WEIGHTS) as (keyof RankWeights)[]).map((k) => w[k]).join(",");
const DEFAULT_FP = fingerprint(RANK_WEIGHTS);

const cache = new Map<string, Scored[]>(); // in-process LRU in production; a plain Map here
export const clearRankCache = () => cache.clear();
export const cacheSize = () => cache.size;

function candidates(snap: CatalogueSnapshot, s: Slots, skip: { budget?: boolean; category?: boolean; personalisable?: boolean } = {}) {
  const funnel: { label: string; n: number }[] = [];
  let list: RankProduct[] = [...snap.products]; // already visible: the snapshot holds nothing else
  funnel.push({ label: "Published and visible (evidence, route, freshness)", n: list.length });
  if (s.age) {
    list = list.filter((p) => overlapsBand(p, s.age!));
    funnel.push({ label: `Age ${s.age}`, n: list.length });
  }
  if (s.budget && !skip.budget) {
    list = list.filter((p) => p.price <= s.budget!);
    funnel.push({ label: `Price up to ₹${s.budget}`, n: list.length });
  }
  if (s.personalisable && !skip.personalisable) {
    list = list.filter((p) => !!p.personalisation);
    funnel.push({ label: "Can be personalised", n: list.length });
  }
  if (s.category && !skip.category) {
    list = list.filter((p) => p.category === s.category);
    funnel.push({ label: `Category ${CATEGORIES[s.category]}`, n: list.length });
  }
  return { list, funnel };
}

function score(p: RankProduct, s: Slots, w: RankWeights = RANK_WEIGHTS): Scored {
  const parts: Record<string, number> = {};
  if (s.category && p.category === s.category) parts.category = w.category;
  const hits = (s.interests ?? []).filter((i) => p.interests.includes(i)).length;
  if (hits) parts.interest = hits * w.interest;
  if (s.age) {
    const [lo, hi] = BAND_MONTHS[s.age];
    const mid = (lo + hi) / 2;
    const pm = (p.ageMin + p.ageMax) / 2;
    parts.age_fit = Math.max(0, Math.round(w.ageFitMax - Math.abs(mid - pm) / w.ageFitDivisor));
  }
  if (s.budget) parts.price_fit = Math.round((p.price / s.budget) * w.priceFit); // closer to the cap means more substantial
  if (s.recipient === "gift" && p.giftable) parts.gift = w.gift;
  parts.curator = p.boost;
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  return { id: p.id, score: total, parts };
}

/** Pick the card's reason line from a product's approved lines (curated text; nothing is generated). */
export function pickReason(approved: readonly ReasonLine[], s: Slots): { line?: ReasonLine; why: string } {
  const by = (tag: ReasonTag, interest?: string) => approved.find((l) => l.tag === tag && (!interest || l.interest === interest));
  const order: [string, () => ReasonLine | undefined][] = [
    ["query mentions an interest this product is tagged with", () => (s.interests ?? []).map((i) => by("interest", i)).find(Boolean)],
    ["query is a gift or occasion", () => (s.recipient === "gift" || s.occasion ? by("gift") : undefined)],
    ["query has a budget", () => (s.budget ? by("budget") : undefined)],
    ["query has a category", () => (s.category ? by("skill") : undefined)],
    ["default: age fit", () => by("age_fit")],
  ];
  for (const [why, f] of order) {
    const l = f();
    if (l) return { line: l, why: `${l.tag}: ${why}` };
  }
  return { line: approved[0], why: "fallback: first approved line" };
}

/** Score order, ties broken by ordinal id compare (the same order for demo ids and the backend's ordered uuids). */
const byScore = (a: Scored, b: Scored) => b.score - a.score || compareIds(a.id, b.id);

/** Search the demo's Data (builds a snapshot first). */
export function search(d: Data, slots: Slots, shown: string[] = [], weights: RankWeights = RANK_WEIGHTS): SearchResult {
  return searchCatalogue(snapshotFromData(d), slots, shown, d.ops, weights);
}

/** Search a catalogue snapshot. The same code serves the demo and the backend. */
export function searchCatalogue(snap: CatalogueSnapshot, slots: Slots, shown: string[], settings: SearchSettings, weights: RankWeights = RANK_WEIGHTS): SearchResult {
  // The weights fingerprint joins the cache key only for an override, so the default key is unchanged.
  const fp = fingerprint(weights);
  const key = `v${snap.version}:${snap.today}:${slotKey(slots)}${fp === DEFAULT_FP ? "" : `:w${fp}`}`;
  const { list, funnel } = candidates(snap, slots);
  const hit = cache.get(key);
  let scored: Scored[];
  if (hit) scored = hit;
  else {
    scored = list.map((p) => score(p, slots, weights)).sort(byScore).slice(0, 20);
    cache.set(key, scored);
    if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  }
  const limit = resultLimit(settings, !!(slots.age && slots.category));
  const productOf = (id: string): RankProduct => {
    const p = snap.byId.get(id);
    if (!p) throw new Error(`[rank]: product ${id} is not in catalogue snapshot v${snap.version}`); // a stale cache entry would land here
    return p;
  };
  // Serve-time steps (not cached, so the cache stays shareable between sessions):
  const adjusted = scored
    .map((r) => (shown.includes(r.id) ? { ...r, score: r.score + weights.alreadyShown, parts: { ...r.parts, already_shown: weights.alreadyShown } } : r))
    .sort(byScore);
  const perBrand: Record<string, number> = {};
  const perCat: Record<string, number> = {};
  const picked: Ranked[] = [];
  const held: Scored[] = []; // eligible but over a cap, in score order
  for (const r of adjusted) {
    if (picked.length >= limit) break;
    const p = productOf(r.id);
    // Max per brand and per category. The category cap is skipped when the parent asked for one category.
    if ((perBrand[p.brandId] ?? 0) >= weights.maxPerBrand || (!slots.category && (perCat[p.category] ?? 0) >= weights.maxPerCategory)) {
      held.push(r);
      continue;
    }
    perBrand[p.brandId] = (perBrand[p.brandId] ?? 0) + 1;
    perCat[p.category] = (perCat[p.category] ?? 0) + 1;
    const { line, why } = pickReason(reasonsOf(snap, p.id), slots);
    picked.push({ ...r, reason: line, reasonWhy: why });
  }
  // Backfill (D33): if the capped list is still short of the limit, fill the rest from the products the caps held
  // back, in score order, after every capped pick. The top of the list stays varied, and no eligible product is
  // held back while there is room for it. The counters are not touched, so the sponsored slot below still
  // respects the caps.
  for (const r of held) {
    if (picked.length >= limit) break;
    const { line, why } = pickReason(reasonsOf(snap, r.id), slots);
    picked.push({ ...r, reason: line, reasonWhy: why, backfill: true });
  }
  // Sponsored slot: at most one, at position 2, and only from products that already passed every filter
  // above (published, visible, current evidence, age, budget, category). Payment buys position, never entry,
  // and never a way past the diversity caps: a sponsored product whose brand (or category, when the parent
  // did not ask for one) is already at its cap is skipped. If none fits, no paid slot is used.
  const spon = settings.sponsoredOn === false ? undefined : list
    .filter((p) => p.sponsored && p.sponsored.until >= snap.today && !picked.some((r) => r.id === p.id))
    .filter((p) => (perBrand[p.brandId] ?? 0) < weights.maxPerBrand && (!!slots.category || (perCat[p.category] ?? 0) < weights.maxPerCategory))
    .map((p) => adjusted.find((r) => r.id === p.id) ?? score(p, slots, weights))
    .sort(byScore)[0];
  if (spon && picked.length) {
    const { line, why } = pickReason(reasonsOf(snap, spon.id), slots);
    picked.splice(Math.min(1, picked.length), 0, { ...spon, reason: line, reasonWhy: why, sponsored: true });
    if (picked.length > limit) picked.pop();
  }
  const relax: Relax[] = [];
  if (!list.length) {
    if (slots.budget) {
      const n = candidates(snap, slots, { budget: true }).list.length;
      if (n) relax.push({ label: "Any budget", patch: "budget", n });
    }
    if (slots.category) {
      const n = candidates(snap, slots, { category: true }).list.length;
      if (n) relax.push({ label: "Any category", patch: "category", n });
    }
    if (slots.personalisable) {
      const n = candidates(snap, slots, { personalisable: true }).list.length;
      if (n) relax.push({ label: "Not just personalisable", patch: "personalisable", n });
    }
  }
  return { ranked: picked, funnel, cache: hit ? "HIT" : "MISS", key, limit, relax, total: list.length };
}

/** Certification questions on the demo's Data. */
export function certSearch(d: Data, slots: Slots, token: string) {
  return certSearchCatalogue(snapshotFromData(d), slots, token);
}

/** Certification questions: only answered from current evidence records. */
export function certSearchCatalogue(snap: CatalogueSnapshot, slots: Slots, token: string) {
  const safety = /^(isi|bis|certified|certification|certificate|safety tested)$/.test(token);
  const re = new RegExp(token.replace(/[-\s]/g, ".?"), "i");
  const { list } = candidates(snap, slots);
  const matches: { product: RankProduct; evidence: string }[] = [];
  for (const p of list) {
    const ev = evidenceOf(snap, p.id).find((e) => (safety ? e.type === "safety_cert" : re.test(e.claimText)));
    if (ev) matches.push({ product: p, evidence: ev.claimText });
  }
  return { safety, matches };
}

/** Add one impression per product id shown on a chat card. Mutates the Data draft it is given. */
export function countImpressions(d: Data, ids: string[]) {
  const imp = (d.impressions ??= {});
  for (const id of ids) imp[id] = (imp[id] ?? 0) + 1;
}

export interface Exposure {
  total: number;
  top: { id: string; n: number }[];
  topShare: number; // 0..1, share of all impressions taken by the top 5
  warn: boolean;
  grid: { band: Band; category: string; n: number; low: boolean }[];
}
/** How concentrated the shown results are, and how deep the live catalogue is per age band × category. */
export function exposure(d: Data): Exposure {
  const imp = d.impressions ?? {};
  const all = Object.entries(imp).map(([id, n]) => ({ id, n })).sort((a, b) => b.n - a.n || a.id.localeCompare(b.id));
  const total = all.reduce((t, x) => t + x.n, 0);
  const top = all.slice(0, 5);
  const topShare = total ? top.reduce((t, x) => t + x.n, 0) / total : 0;
  const warnAt = (d.ops.exposureWarnPct ?? 50) / 100;
  const min = d.ops.minPerCell ?? 3;
  const live = d.products.filter((p) => visibility(d, p).visible);
  const grid = BANDS.flatMap((band) =>
    Object.keys(CATEGORIES).map((category) => {
      const n = live.filter((p) => p.category === category && overlapsBand(p, band)).length;
      return { band, category, n, low: n < min };
    }),
  );
  return { total, top, topShare, warn: total > 0 && topShare > warnAt, grid };
}
