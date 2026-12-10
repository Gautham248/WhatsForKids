// Business rules: demo clock, current evidence, claim lint, publish gate, visibility.
// In the real build these are a DB view (evidence_current), a DB function (publish gate)
// and a nightly sweep. Here they are derived on read so you can time-travel in Admin > Ops.

import { DEVELOPMENTAL_RE, SAFETY_RE } from "./claims";
import { Clock, dayOf, DEMO_TIME_ZONE, offsetClock, systemClock } from "./clock";
import { ClaimType, Data, Evidence, Product, Profile, Status, STAGES, BAND_MONTHS, Band, NO_BRAND, brandOf } from "./types";

export const STALE_DAYS = 30;

/** The demo clock: real time moved forward by Admin > Ops "+N days". Pass an explicit clock to fix the time (tests, parity). */
export const demoClock = (d: Pick<Data, "ops">): Clock => offsetClock(systemClock, d.ops.clockOffsetDays);
export const nowOf = (d: Pick<Data, "ops">, clock: Clock = demoClock(d)) => clock.now();
export const todayOf = (d: Pick<Data, "ops">, clock: Clock = demoClock(d)) => dayOf(nowOf(d, clock), DEMO_TIME_ZONE);
export const daysBetween = (aIso: string, bIso: string) => Math.round((Date.parse(bIso) - Date.parse(aIso)) / 86400000);

/** Approved and not expired on `today` (YYYY-MM-DD). */
export const isCurrentOn = (e: Evidence, today: string) => e.status === "approved" && (e.expiresOn === null || e.expiresOn >= today);
export const isCurrent = (e: Evidence, d: Data, clock?: Clock) => isCurrentOn(e, todayOf(d, clock));
export const evidenceCurrent = (d: Data, productId: string, clock?: Clock) => {
  const today = todayOf(d, clock);
  return d.evidence.filter((e) => e.productId === productId && isCurrentOn(e, today));
};
export const evidenceState = (e: Evidence, d: Data, clock?: Clock): "current" | "expired" | "pending" | "rejected" =>
  e.status === "pending" ? "pending" : e.status === "rejected" ? "rejected" : isCurrent(e, d, clock) ? "current" : "expired";


export interface Lint {
  claim: ClaimType;
  where: string;
  match: string;
}
/** Which restricted claims does this product's page assert? (age and material are always asserted when present) */
export function assertedClaims(p: Product, profile?: Profile): { claims: Set<ClaimType>; lint: Lint[] } {
  const claims = new Set<ClaimType>(["age_suitability"]);
  const lint: Lint[] = [];
  if (p.material) claims.add("material");
  const texts: [string, string][] = [["short description", p.shortDesc]];
  if (profile) {
    texts.push(["intro", profile.intro], ["why we picked it", profile.why]);
    profile.points.forEach((x, i) => texts.push([`point ${i + 1}`, x.title + " " + x.body]));
    profile.play.forEach((x, i) => texts.push([`play idea ${i + 1}`, x.title + " " + x.prompt]));
  }
  for (const [where, t] of texts) {
    const s = t.match(SAFETY_RE);
    if (s) {
      claims.add("safety_cert");
      lint.push({ claim: "safety_cert", where, match: s[0] });
    }
    const v = t.match(DEVELOPMENTAL_RE);
    if (v) {
      claims.add("developmental");
      lint.push({ claim: "developmental", where, match: v[0] });
    }
  }
  return { claims, lint };
}

export interface GateItem {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}
// Shared predicates. publishGate (to publish) and visibility (to stay live) BOTH call these, so the two can
// never drift apart again (finding F1: visibility used to skip brand, authorisation and photo). If you add a
// condition that must hold for a product to be live, add it here and use it in both functions.
/** The product's brand is on file (brandOf does not return the placeholder). */
export const brandOnFile = (d: Pick<Data, "brands">, p: Product) => brandOf(d, p.brandId) !== NO_BRAND;
/** The product's brand has an authorisation that has not expired (expiresOn >= today on the demo clock). */
export const authorisationCurrent = (d: Data, p: Product, clock?: Clock) => {
  const a = brandOf(d, p.brandId).authorisation;
  return !!a && a.expiresOn >= todayOf(d, clock);
};
/** The product has a photo. */
export const photoSet = (p: Product) => !!(p.photo ?? "").trim();

export function publishGate(d: Data, p: Product, clock?: Clock): GateItem[] {
  const brand = brandOnFile(d, p) ? brandOf(d, p.brandId) : undefined;
  const profile = d.profiles[p.id];
  const route = d.routes[p.id];
  const { claims } = assertedClaims(p, profile);
  const cur = evidenceCurrent(d, p.id, clock);
  const missing = [...claims].filter((c) => !cur.some((e) => e.type === c));
  const approvedReasons = d.reasons.filter((r) => r.productId === p.id && r.approved);
  return [
    { key: "name", label: "Name and brand set", ok: !!p.name.trim() && brandOnFile(d, p), detail: brand ? `${p.name || "(no name)"} · ${brand.name}` : "no brand on file" },
    { key: "photo", label: "Photo set", ok: photoSet(p), detail: p.photo || "no photo" },
    { key: "age", label: "Age band set", ok: p.ageMax > p.ageMin && p.ageMin >= 0, detail: `${p.ageMin}–${p.ageMax} months` },
    { key: "price", label: "Price and 'as of' date set", ok: p.price > 0 && !!p.priceAsOf, detail: `₹${p.price} as of ${p.priceAsOf}` },
    { key: "url", label: "Source URL set", ok: /^https?:\/\//.test(p.sourceUrl), detail: p.sourceUrl },
    { key: "auth", label: "Brand authorisation current", ok: authorisationCurrent(d, p, clock), detail: brand?.authorisation ? `expires ${brand.authorisation.expiresOn}` : "none on file" },
    { key: "profile", label: "Editorial profile approved", ok: profile?.state === "approved", detail: profile ? profile.state : "no profile" },
    { key: "reasons", label: "At least 3 approved reason lines", ok: approvedReasons.length >= 3, detail: `${approvedReasons.length} approved` },
    { key: "route", label: "Active purchase route and disclosure", ok: route?.status === "active" && route.disclosure.length > 10, detail: route ? `${route.kind}, ${route.status}` : "no route" },
    { key: "evidence", label: "Evidence for every restricted claim", ok: missing.length === 0, detail: missing.length ? `missing or expired: ${missing.join(", ")}` : `covers ${[...claims].join(", ")}` },
  ];
}
export const gatePasses = (d: Data, p: Product, clock?: Clock) => publishGate(d, p, clock).every((g) => g.ok);

/** Is the product visible to parents right now, and if not why not? (the nightly sweep, derived on read) */
export function visibility(d: Data, p: Product, clock?: Clock): { visible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (p.status !== "published") reasons.push(p.status === "suspended" ? `Suspended: ${p.suspendedReason ?? "unpublished"}` : `Not published (stage: ${p.status})`);
  else {
    const today = todayOf(d, clock);
    // Same predicates as publishGate (see the note above brandOnFile).
    if (!brandOnFile(d, p)) reasons.push("Brand not on file");
    if (!authorisationCurrent(d, p, clock)) {
      const a = brandOf(d, p.brandId).authorisation;
      reasons.push(a ? `Brand authorisation expired on ${a.expiresOn}` : "No brand authorisation on file");
    }
    if (!photoSet(p)) reasons.push("No photo");
    const profile = d.profiles[p.id];
    const { claims } = assertedClaims(p, profile);
    const cur = evidenceCurrent(d, p.id, clock);
    for (const c of claims) if (!cur.some((e) => e.type === c)) reasons.push(`Evidence missing or expired for ${c}`);
    if (daysBetween(p.lastCheckedAt, today) > STALE_DAYS) reasons.push(`Stale: not refreshed for more than ${STALE_DAYS} days`);
    const route = d.routes[p.id];
    if (!route || route.status !== "active") reasons.push("No active purchase route");
  }
  return { visible: reasons.length === 0, reasons };
}

export const nextStage = (s: Status): Status | null => {
  const i = STAGES.indexOf(s);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : null;
};
export const prevStage = (s: Status): Status | null => {
  const i = STAGES.indexOf(s);
  return i > 0 ? STAGES[i - 1] : null;
};
export const stageIndex = (s: Status) => STAGES.indexOf(s);

export const overlapsBand = (p: Pick<Product, "ageMin" | "ageMax">, b: Band) => p.ageMin <= BAND_MONTHS[b][1] && p.ageMax >= BAND_MONTHS[b][0];
