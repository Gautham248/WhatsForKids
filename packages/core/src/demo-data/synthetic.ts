// SYNTHETIC catalogue: about 200 generated DUMMY products for testing ranking, diversity, no-match and
// exposure mechanics. None of this is real. Never export these rows to a production database, and treat
// any ranking weight tuned on them as provisional.
//
// Deterministic: a seeded PRNG (mulberry32, SYNTHETIC_SEED) picks the details; no Math.random, no clock
// except the `base` date passed in (dates are relative to it, ids are not). Same ids every run.
//
// Layout (by "anchor" cell = the age band the product starts in × category):
//   - DENSE cells (8-12 products): see DENSE below.
//   - THIN cells (0-1 product): see THIN below. Products elsewhere never stretch their age range into a
//     thin cell, so the catalogue-depth grid (which counts every band a product overlaps) still flags them.
//   - every other cell: 3-5 products.
//   - brand skew: Alder ~40, Birch/Cedar/Delta/Elm 15-25 each, Fern exactly 1, the rest spread thinly.
//
// Deliberate cases (ids are listed at run time in SYNTHETIC_CASES / makeSyntheticProducts().cases):
//   - stale:      3 published products last checked 21 days ago -> hidden from +10 days (stale > 30 days)
//   - expiring:   3 published products with "ISI-marked." in the copy and a safety_cert evidence row that
//                 expires at +25 days -> hidden from +26 days
//   - suspended:  2 products suspended with a reason
//   - noPhoto:    2 products (Commercial onboarding) with no photo -> gate check "Photo set" fails
//   - noBrand:    2 products (Commercial onboarding) whose brand is not on file -> "Name and brand set" fails
//   - claimNoEvidence: 4 published products whose copy asserts a claim with no evidence row
//                 (2 "Non-toxic", 2 "Develops fine motor control") -> never visible to parents
//   - sponsoredValid / sponsoredExpired: one current paid window, one that ended 5 days ago
//   - boundary:   products priced exactly at 499/500/501, 999/1000/1001, 1999/2000/2001, 4999/5000/5001
//   - personalisable: 5 products with a personalisation note
//   - about 10% giftable, curator boost 0-10

import { BAND_MONTHS, BANDS, Band, CATEGORIES, INTERESTS, Evidence, Product, Profile, ReasonLine, Route, Status, StatusLog, ageText, brandOf } from "../types";
import { addDays, disclosureFor, hostFor, isoDay, makeBrands, profileFor, reasonsFor, routeKindFor } from "./seed";

export const SYNTHETIC_SEED = 20261127;
/** Brand id that is deliberately not on file. */
export const SYN_MISSING_BRAND = "b-syn-missing";

/** Small seeded PRNG (mulberry32). Returns floats in [0, 1). */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cellKey = (b: Band, c: string) => `${b}:${c}`;

/** Cells with 0 or 1 product (and no other product's age range reaching into them). */
export const THIN: Record<string, 0 | 1> = {
  "13+:soft": 0,
  "13+:sensory": 0,
  "13+:building": 0,
  "13+:pretend": 1,
  "13+:books": 1,
  "0-2:stem": 0,
  "0-2:art": 1,
  "9-12:soft": 1,
  "9-12:sensory": 0,
  "6-8:soft": 0,
};
/** Cells with 8-12 products. */
export const DENSE: Record<string, number> = {
  "3-5:building": 10,
  "3-5:pretend": 11,
  "6-8:stem": 12,
  "6-8:art": 9,
  "0-2:sensory": 10,
  "3-5:books": 8,
  "9-12:puzzles": 9,
};

const NAMES: Record<string, string[]> = {
  building: ["Wooden stacker set", "Block tower kit", "Brick tub", "Arch builder set"],
  pretend: ["Play kitchen set", "Toy shop counter", "Doctor role-play kit", "Tea party set"],
  art: ["Crayon roll", "Paint pot set", "Sticker craft pack", "Clay modelling kit"],
  books: ["Board book", "Picture book", "Story collection", "Activity book"],
  outdoor: ["Garden tool set", "Sand play kit", "Skipping rope set", "Ball and net set"],
  puzzles: ["Jigsaw puzzle", "Shape sorter", "Memory card game", "Logic board game"],
  music: ["Shaker set", "Xylophone", "Hand drum", "Rhythm sticks"],
  stem: ["Magnet lab kit", "Circuit kit", "Microscope starter", "Coding cards"],
  soft: ["Plush bear", "Plush rabbit", "Comfort blanket toy", "Plush whale"],
  sensory: ["Texture ball set", "Water play tray", "Sensory bottle set", "Squish blocks"],
};
const MATERIAL: Record<string, string> = {
  building: "Wood (synthetic listing)", pretend: "Wood and fabric (synthetic listing)", art: "Card and paper (synthetic listing)",
  books: "Paper and board", outdoor: "Plastic and steel (synthetic listing)", puzzles: "Card (synthetic listing)",
  music: "Wood (synthetic listing)", stem: "Plastic (synthetic listing)", soft: "Cotton fabric (synthetic listing)", sensory: "Silicone (synthetic listing)",
};
const EMOJI: Record<string, string> = { building: "🧱", pretend: "🍳", art: "🖍️", books: "📖", outdoor: "⛱️", puzzles: "🧩", music: "🎵", stem: "🧪", soft: "🧸", sensory: "🫧" };
const COLORS = ["#eef1f5", "#e9eef7", "#eef5ec", "#f6efe6", "#f3ecf6", "#eaf4f4", "#f7f1e1", "#f1eeea"];
// Interest weights: some tags common, some rare.
const INTEREST_WEIGHT: Record<string, number> = { animals: 10, building: 9, vehicles: 8, stories: 8, art: 5, nature: 5, pretend: 4, music: 4, dinosaurs: 2, space: 1 };
const PRE_PUBLISH: Status[] = ["discovered", "screened", "selected", "evidence_check", "expert_review", "commercial_onboarding"];
// Exact boundary prices, placed in specific cells so the evaluation can query them by age + category.
const BOUNDARY: Record<string, number[]> = {
  "3-5:pretend": [499, 500, 501, 999, 1000, 1001],
  "6-8:stem": [1999, 2000, 2001, 4999, 5000, 5001],
  "0-2:sensory": [499, 501, 1000, 1001],
};

export interface SyntheticCases {
  stale: string[];
  expiring: string[];
  suspended: string[];
  noPhoto: string[];
  noBrand: string[];
  claimNoEvidence: string[];
  sponsoredValid: string[];
  sponsoredExpired: string[];
  boundary: string[];
  personalisable: string[];
  thinCells: string[];
  denseCells: string[];
}
export interface SyntheticCatalogue {
  products: Product[];
  evidence: Evidence[];
  profiles: Record<string, Profile>;
  reasons: ReasonLine[];
  routes: Record<string, Route>;
  statusLog: StatusLog[];
  cases: SyntheticCases;
}

interface Draft {
  band: Band;
  cat: string;
  min: number;
  max: number;
  price?: number;
  forcedPublished: boolean; // thin-cell, boundary and Alder-building products are always published and plain
  brand?: string;
}

export function makeSyntheticProducts(base: Date): SyntheticCatalogue {
  const rnd = mulberry32(SYNTHETIC_SEED);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const shuffle = <T,>(xs: T[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const day = (n: number) => isoDay(addDays(base, n));
  const cats = Object.keys(CATEGORIES);
  const isThin = (b: Band, c: string) => cellKey(b, c) in THIN;

  // 1. How many products start in each cell.
  const drafts: Draft[] = [];
  BANDS.forEach((band, bi) => {
    cats.forEach((cat, ci) => {
      const k = cellKey(band, cat);
      const n = k in THIN ? THIN[k] : k in DENSE ? DENSE[k] : 3 + ((bi * 3 + ci * 2) % 3);
      const bound = BOUNDARY[k] ?? [];
      for (let i = 0; i < n; i++) {
        const [lo, hi] = BAND_MONTHS[band];
        const next = BANDS[bi + 1];
        const mode = rnd();
        let min: number, max: number;
        const coversWide = ["0-2", "3-5", "6-8"].includes(band) && !["0-2", "3-5", "6-8"].some((b) => isThin(b as Band, cat));
        if (mode > 0.92 && coversWide && !(k in THIN)) {
          min = 18; max = 96; // wide range
        } else if (mode > 0.6 && next && !isThin(next, cat) && !(k in THIN)) {
          min = int(lo + Math.floor((hi - lo) / 2), hi); // two bands, overlapping into the next
          max = int(BAND_MONTHS[next][0], BAND_MONTHS[next][0] + Math.floor((BAND_MONTHS[next][1] - BAND_MONTHS[next][0]) / 2));
        } else {
          const span = hi - lo;
          min = lo + int(0, Math.floor(span / 4));
          max = Math.max(min + 6, hi - int(0, Math.floor(span / 4)));
          max = Math.min(max, hi);
        }
        drafts.push({ band, cat, min, max, price: bound[i], forcedPublished: k in THIN || i < bound.length || (k === "3-5:building" && i < 7) });
      }
    });
  });

  // 2. Brands: Alder takes 7 of the 3-5 building products (for the diversity cap), the rest by quota.
  const N = drafts.length;
  const quota: string[] = [];
  const add = (id: string, n: number) => { for (let i = 0; i < n; i++) quota.push(id); };
  add("b-syn-alder", 40 - 7);
  add("b-syn-birch", 22);
  add("b-syn-cedar", 20);
  add("b-syn-delta", 18);
  add("b-syn-elm", 16);
  add("b-syn-fern", 1);
  const rest = ["b-syn-gale", "b-syn-hazel", "b-oak", "b-tinker", "b-pebble", "b-nimbus", "b-kiki"];
  for (let i = 0; quota.length < N - 7; i++) quota.push(rest[i % rest.length]);
  const pool = shuffle(quota);
  let alderBuilding = 0;
  for (const d of drafts) {
    if (d.band === "3-5" && d.cat === "building" && alderBuilding < 7) { d.brand = "b-syn-alder"; alderBuilding++; }
    else d.brand = pool.pop()!;
  }

  // 3. Statuses: forced products are published; otherwise 3 of every 4 are published, the 4th is spread
  //    across the earlier stages.
  let plain = 0;
  const status: Status[] = drafts.map((d) => (d.forcedPublished ? "published" : plain++ % 4 === 3 ? PRE_PUBLISH[Math.floor(plain / 4) % PRE_PUBLISH.length] : "published"));

  // 4. Build products.
  const seq: Record<string, number> = {};
  const products: Product[] = drafts.map((d, i) => {
    const id = `syn-${String(i + 1).padStart(3, "0")}`;
    seq[d.cat] = (seq[d.cat] ?? 0) + 1;
    const base = NAMES[d.cat][(seq[d.cat] - 1) % NAMES[d.cat].length];
    const name = `${base} ${String(seq[d.cat]).padStart(2, "0")}`;
    const tier = rnd();
    const price =
      d.price ??
      (tier < 0.25 ? int(2, 4) * 100 + pick([49, 99]) : tier < 0.55 ? int(5, 9) * 100 + pick([49, 99]) : tier < 0.8 ? int(10, 19) * 100 + pick([49, 99]) : tier < 0.97 ? int(20, 49) * 100 + pick([49, 99]) : int(50, 69) * 100 + pick([49, 99]));
    const nInt = pick([0, 1, 1, 1, 2, 2, 3]);
    const interests: string[] = [];
    const tagPool = Object.keys(INTERESTS);
    const total = tagPool.reduce((t, k) => t + INTEREST_WEIGHT[k], 0);
    while (interests.length < nInt) {
      let r = rnd() * total;
      const tag = tagPool.find((k) => (r -= INTEREST_WEIGHT[k]) < 0) ?? tagPool[0];
      if (!interests.includes(tag)) interests.push(tag);
    }
    const checked = int(1, 4); // at most 4 days ago, so nothing but the deliberate cases drops out by +26 days
    const brand = d.brand!;
    return {
      id,
      brandId: brand,
      name,
      sourceUrl: `https://${hostFor(brand)}/products/${id}`,
      price,
      priceAsOf: day(-checked),
      emoji: EMOJI[d.cat],
      photo: `https://cdn.example.com/${id}.jpg`,
      color: COLORS[i % COLORS.length],
      category: d.cat,
      ageMin: d.min,
      ageMax: d.max,
      interests,
      material: MATERIAL[d.cat],
      pieces: String(int(1, 60)),
      availability: "In stock at the brand (as researched)",
      cleaning: d.cat === "soft" ? "Machine wash at 30°C" : "Wipe with a damp cloth",
      shortDesc: `Synthetic test product: a ${base.toLowerCase()} for ${ageText(d.min, d.max)}. Not a real item.`,
      status: status[i],
      lastCheckedAt: day(-checked),
      giftable: rnd() < 0.1,
      boost: int(0, 10),
      live: { price, availability: "In stock", http: 200 },
      synthetic: true,
    };
  });

  // 5. Deliberate cases, drawn from plain published products in non-thin cells.
  const plainPublished = shuffle(products.filter((p, i) => p.status === "published" && !drafts[i].forcedPublished));
  const prePublish = shuffle(products.filter((p) => p.status !== "published"));
  const take = (from: Product[], n: number) => from.splice(0, n);
  const cases: SyntheticCases = {
    stale: [], expiring: [], suspended: [], noPhoto: [], noBrand: [], claimNoEvidence: [],
    sponsoredValid: [], sponsoredExpired: [], boundary: [], personalisable: [],
    thinCells: Object.keys(THIN), denseCells: Object.keys(DENSE),
  };
  for (const p of take(plainPublished, 3)) { p.lastCheckedAt = day(-21); p.priceAsOf = day(-21); cases.stale.push(p.id); }
  for (const p of take(plainPublished, 3)) { p.shortDesc += " ISI-marked."; cases.expiring.push(p.id); }
  for (const p of take(plainPublished, 2)) { p.status = "suspended"; p.suspendedReason = "Brand paused this listing (synthetic test case)"; cases.suspended.push(p.id); }
  const claims = take(plainPublished, 4);
  claims.forEach((p, i) => { p.shortDesc += i < 2 ? " Non-toxic finish throughout." : " Develops fine motor control."; cases.claimNoEvidence.push(p.id); });
  for (const p of take(plainPublished, 1)) { p.sponsored = { until: day(30) }; cases.sponsoredValid.push(p.id); }
  for (const p of take(plainPublished, 1)) { p.sponsored = { until: day(-5) }; cases.sponsoredExpired.push(p.id); }
  const notes = ["Name printed on the box lid", "Initials stitched on the tag", "Name painted on one piece", "Message printed on the first page", "Name engraved on the base"];
  take(plainPublished, 5).forEach((p, i) => { p.personalisation = `${notes[i]}, chosen on the brand's site`; cases.personalisable.push(p.id); });
  for (const p of take(prePublish, 2)) { p.status = "commercial_onboarding"; p.photo = ""; cases.noPhoto.push(p.id); }
  for (const p of take(prePublish, 2)) { p.status = "commercial_onboarding"; p.brandId = SYN_MISSING_BRAND; p.sourceUrl = `https://${hostFor(SYN_MISSING_BRAND)}/products/${p.id}`; cases.noBrand.push(p.id); }
  cases.boundary = products.filter((p, i) => drafts[i].price !== undefined).map((p) => p.id);
  for (const k of Object.keys(cases) as (keyof SyntheticCases)[]) if (!k.endsWith("Cells")) cases[k].sort();

  // 6. Evidence, profiles, reason lines, routes, status log (same shapes and rules as lib/seed.ts).
  const brands = makeBrands(base, true);
  const brandName = (id: string) => brandOf({ brands }, id).name;
  const evidence: Evidence[] = [];
  const addEv = (p: Product, type: Evidence["type"], text: string, doc: string, issued: number, expires: number | null) =>
    evidence.push({ id: `e-${p.id}-${type}`, productId: p.id, type, claimText: text, docName: doc, issuedOn: day(issued), expiresOn: expires === null ? null : day(expires), approver: "Client approver (synthetic)", status: "approved" });
  const evidenced = new Set<Status>(["published", "expert_review", "commercial_onboarding", "suspended"]);
  const noSafety = new Set(["books", "art"]);
  const safetyClaimNoEv = new Set(claims.slice(0, 2).map((p) => p.id));
  const expiring = new Set(cases.expiring);
  for (const p of products) {
    if (!evidenced.has(p.status)) continue;
    addEv(p, "age_suitability", `Age grading ${ageText(p.ageMin, p.ageMax)} reviewed (synthetic record).`, `age-review-${p.id}.pdf`, -20, null);
    addEv(p, "material", `Maker's declaration: ${p.material} (synthetic record).`, `material-declaration-${p.id}.pdf`, -20, null);
    if (expiring.has(p.id)) addEv(p, "safety_cert", `ISI mark verified under licence SYN-${p.id} (synthetic record).`, `safety-${p.id}.pdf`, -60, 25);
    else if (!noSafety.has(p.category) && !safetyClaimNoEv.has(p.id)) addEv(p, "safety_cert", `Safety test report SYN-${p.id} (synthetic record).`, `safety-${p.id}.pdf`, -60, 365);
  }
  const profiles: Record<string, Profile> = {};
  const reasons: ReasonLine[] = [];
  const routes: Record<string, Route> = {};
  for (const p of products) {
    if (p.status === "published" || p.status === "commercial_onboarding" || p.status === "suspended") {
      profiles[p.id] = profileFor(p, brandName(p.brandId), "Curator (synthetic)");
      reasons.push(...reasonsFor(p, true));
      const kind = routeKindFor(p.brandId);
      routes[p.id] = {
        productId: p.id,
        kind,
        status: p.status === "commercial_onboarding" ? "inactive" : "active",
        disclosure: disclosureFor(kind, brandName(p.brandId)),
        url: kind === "none" ? p.sourceUrl : `${p.sourceUrl}?ref=wfk-demo`,
      };
    }
  }
  const statusLog: StatusLog[] = products.map((p) => ({
    id: `l-${p.id}`, productId: p.id, from: null, to: p.status, at: day(-30), actor: "Synthetic seed",
    ...(p.status === "suspended" ? { skippedReason: p.suspendedReason } : {}),
  }));
  return { products, evidence, profiles, reasons, routes, statusLog, cases };
}

/** The deliberate test cases, by product id (fixed, because the generator is deterministic). */
export const syntheticCases = (base = new Date()) => makeSyntheticProducts(base).cases;
