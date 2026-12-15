// Ranking evaluation harness: npm run test:ranking   (or: npx tsx scripts/ranking-eval.ts --compare ['{"interest":25}'])
//
// Runs the labelled cases in scripts/ranking-cases.ts against the demo data WITH the synthetic catalogue,
// at demo-clock offsets 0, +10 and +26 days (on copies of the data), and checks properties:
//   HARD (exit 1 if any fails): filters hold, no hidden/stale/evidence-missing/unpublished product appears,
//     no product with expired authorisation, missing photo or missing brand appears,
//     no eligible product is dropped, diversity caps, result limit, sponsored rules, budget boundaries,
//     relax pills instead of a dead end, the budget step, cases parse as labelled, and the deliberate
//     stale/expiring products drop out exactly on schedule.
//   REPORTED (provisional, never enforced): expected counts, reason-tag priority, top result has the highest
//     interest overlap, order changes on a repeated query, sponsored present, top-5 impression share,
//     zero-result share, and what the diversity caps cost (products removed by the brand or category cap,
//     and the queries left furthest short of their limit because of them; finding F5).
// The synthetic catalogue is dummy data, so the reported measures say little about real products.

import { makeSeed } from "@wfk/core/demo-data/seed";
import { search, clearRankCache, exposure, RANK_WEIGHTS, RankWeights, Ranked, SearchResult } from "@wfk/core/rank";
import { initialChat, runTurn, Chat } from "@wfk/core/chat";
import { assertedClaims, daysBetween, evidenceCurrent, STALE_DAYS, todayOf, visibility } from "@wfk/core/gate";
import { BAND_MONTHS, BUDGETS, CATEGORIES, Data, Product, ReasonTag, Slots, bandLabel, resultLimit } from "@wfk/core/types";
import { makeSyntheticProducts } from "@wfk/core/demo-data/synthetic";
import { RANKING_CASES, RankCase } from "./ranking-cases";

const OFFSETS = [0, 10, 26];
const now = new Date();
const BASE = makeSeed(now, { synthetic: true });
const SYN = makeSyntheticProducts(now).cases;
const args = process.argv.slice(2);
const compareAt = args.indexOf("--compare");
const ALT: RankWeights = compareAt >= 0 ? { ...RANK_WEIGHTS, ...(args[compareAt + 1] && !args[compareAt + 1].startsWith("--") ? JSON.parse(args[compareAt + 1]) : { interest: 25 }) } : RANK_WEIGHTS;
const verbose = args.includes("--verbose");

// ---------- data copies ----------
function dataAt(offset: number, patch?: (d: Data) => void): Data {
  const d = structuredClone(BASE);
  d.ops.clockOffsetDays = offset;
  d.ops.llmDisabled = true; // rules only: no model, simulated or real
  d.ops.parserModel = "simulated";
  d.impressions = {};
  patch?.(d);
  clearRankCache();
  return d;
}
const wide = (d: Data) => { d.ops.limitSpecific = 12; d.ops.limitVague = 12; };
const roomy = (d: Data) => { d.ops.limitSpecific = 20; d.ops.limitVague = 20; };

// ---------- independent oracles (do not reuse search's own filter code) ----------
const prod = (d: Data, id: string) => d.products.find((p) => p.id === id)!;
/** Brand on file, authorisation current, photo set: read straight from the data, not via lib/gate.ts helpers. */
function brandPhotoWhy(d: Data, p: Product): string | null {
  const brand = d.brands.find((x) => x.id === p.brandId);
  if (!brand) return `brand ${p.brandId || "(none)"} not on file`;
  if (!brand.authorisation) return `brand ${brand.id} has no authorisation`;
  if (brand.authorisation.expiresOn < todayOf(d)) return `brand ${brand.id} authorisation expired ${brand.authorisation.expiresOn}`;
  if (!p.photo || !p.photo.trim()) return "no photo";
  return null;
}
function hiddenWhy(d: Data, p: Product, offset: number): string | null {
  if (p.status !== "published") return `status ${p.status}`;
  const bp = brandPhotoWhy(d, p);
  if (bp) return bp;
  if (daysBetween(p.lastCheckedAt, todayOf(d)) > STALE_DAYS) return "stale";
  if (d.routes[p.id]?.status !== "active") return "no active route";
  const cur = evidenceCurrent(d, p.id);
  for (const c of assertedClaims(p, d.profiles[p.id]).claims) if (!cur.some((e) => e.type === c)) return `no current evidence for ${c}`;
  if (SYN.claimNoEvidence.includes(p.id) || SYN.suspended.includes(p.id) || SYN.noPhoto.includes(p.id) || SYN.noBrand.includes(p.id)) return "deliberately hidden case";
  if (offset >= 10 && SYN.stale.includes(p.id)) return "deliberately stale case";
  if (offset >= 26 && SYN.expiring.includes(p.id)) return "deliberately expired case";
  return null;
}
function filterWhy(p: Product, s: Slots): string | null {
  if (s.age) { const [lo, hi] = BAND_MONTHS[s.age]; if (p.ageMin > hi || p.ageMax < lo) return `age ${p.ageMin}-${p.ageMax}m outside ${s.age}`; }
  if (s.budget && p.price > s.budget) return `price ${p.price} > ${s.budget}`;
  if (s.category && p.category !== s.category) return `category ${p.category} ≠ ${s.category}`;
  if (s.personalisable && !p.personalisation) return "not personalisable";
  return null;
}
function expectedTag(d: Data, p: Product, s: Slots): ReasonTag | undefined {
  const lines = d.reasons.filter((r) => r.productId === p.id && r.approved);
  const has = (t: ReasonTag, i?: string) => lines.some((l) => l.tag === t && (!i || l.interest === i));
  if ((s.interests ?? []).some((i) => has("interest", i))) return "interest";
  if ((s.recipient === "gift" || s.occasion) && has("gift")) return "gift";
  if (s.budget && has("budget")) return "budget";
  if (s.category && has("skill")) return "skill";
  if (has("age_fit")) return "age_fit";
  return lines[0]?.tag;
}
const overlap = (p: Product, s: Slots) => (s.interests ?? []).filter((i) => p.interests.includes(i)).length;

// ---------- property bookkeeping ----------
interface Tally { hard: boolean; pass: number; total: number; fails: string[] }
type Board = Map<string, Tally>;
const check = (b: Board, name: string, hard: boolean, pass: boolean, detail: string) => {
  const t = b.get(name) ?? { hard, pass: 0, total: 0, fails: [] };
  t.total++;
  if (pass) t.pass++;
  else t.fails.push(detail);
  b.set(name, t);
};

// ---------- running one case ----------
interface Outcome { slots: Slots; result?: SearchResult; ranked: Ranked[]; reply?: string; pills: string[]; parsed?: Slots; second?: Ranked[]; shownIds: string[] }
function run(d: Data, c: RankCase): Outcome {
  if (c.slots) {
    // Boundary cases isolate the price filter: room for 20 and no diversity caps, so only price decides.
    const result = c.expect.boundary ? search(d, c.slots, [], { ...RANK_WEIGHTS, maxPerBrand: 99, maxPerCategory: 99 }) : search(d, c.slots);
    return { slots: c.slots, result, ranked: result.ranked, pills: [], shownIds: result.ranked.map((r) => r.id) };
  }
  let chat: Chat = initialChat();
  const out = runTurn(d, chat, { kind: "text", text: c.text! });
  chat = out.chat;
  const last = chat.msgs[chat.msgs.length - 1];
  const o: Outcome = { slots: chat.slots, result: chat.info?.result, ranked: chat.info?.result?.ranked ?? [], reply: last.text, pills: (last.pills ?? []).map((p) => p.label), parsed: chat.info?.parsed, shownIds: [...(out.shownIds ?? [])] };
  if (!last.cards?.length) o.ranked = []; // a reply without cards shows nothing, whatever was searched
  if (c.expect.repeat) {
    const again = runTurn(d, chat, { kind: "text", text: c.text! });
    o.second = again.chat.info?.result?.ranked ?? [];
    o.shownIds.push(...(again.shownIds ?? []));
  }
  return o;
}

function evaluate(d: Data, offset: number, c: RankCase, b: Board, impressions: Record<string, number>): Outcome {
  const w = c.expect.boundary ? dataAt(offset, roomy) : c.expect.wideLimit ? dataAt(offset, wide) : d;
  const o = run(w, c);
  if (!c.expect.boundary && (o.result || o.ranked.length)) capCost(w, c, o.slots, offset);
  for (const id of o.shownIds) impressions[id] = (impressions[id] ?? 0) + 1;
  const s = o.slots;
  const tag = `[${c.id}]`;

  // Case validity: the parser read what the label says.
  if (c.text && c.expectSlots) {
    const got = o.parsed ?? {};
    const bad = Object.entries(c.expectSlots).filter(([k, v]) => JSON.stringify((got as Record<string, unknown>)[k]) !== JSON.stringify(v));
    check(b, "case parses as labelled", true, !bad.length, `${tag} expected ${JSON.stringify(c.expectSlots)}, parsed ${JSON.stringify(got)}`);
  }

  // Universal hard checks.
  const today = todayOf(w);
  for (const r of o.ranked) {
    const p = prod(w, r.id);
    const f = filterWhy(p, s);
    check(b, "every result passes the filters", true, !f, `${tag} ${r.id}: ${f}`);
    const h = hiddenWhy(w, p, offset);
    check(b, "no hidden/stale/no-evidence/unpublished product", true, !h, `${tag} ${r.id}: ${h}`);
    const bp = brandPhotoWhy(w, p);
    check(b, NO_BRAND_PHOTO, true, !bp, `${tag} ${r.id}: ${bp}`);
  }
  if (o.result) {
    const eligible = w.products.filter((p) => !hiddenWhy(w, p, offset) && !filterWhy(p, s)).length;
    check(b, "no eligible product dropped (total = oracle)", true, o.result.total === eligible, `${tag} search total ${o.result.total}, oracle ${eligible}`);
  }
  if (c.expect.boundary) return boundaryOnly(w, c, o, b, tag); // an isolation probe: caps are off on purpose
  // Diversity caps with backfill (D33). The caps hold over every non-backfill card (sponsored included). A card
  // marked backfill must really be over a cap, and must come after every capped pick. Backfill exists only to fill
  // room, so the list is full whenever enough products are eligible.
  const perBrand: Record<string, number> = {};
  const perCat: Record<string, number> = {};
  const capped = o.ranked.filter((r) => !r.backfill);
  const filled = o.ranked.filter((r) => r.backfill);
  for (const r of capped) { const p = prod(w, r.id); perBrand[p.brandId] = (perBrand[p.brandId] ?? 0) + 1; perCat[p.category] = (perCat[p.category] ?? 0) + 1; }
  const list = () => o.ranked.map((r) => `${r.id}${r.sponsored ? "(sponsored)" : r.backfill ? "(backfill)" : ""}`).join(",");
  const overBrand = Object.entries(perBrand).filter(([, n]) => n > RANK_WEIGHTS.maxPerBrand);
  check(b, `max ${RANK_WEIGHTS.maxPerBrand} per brand before backfill`, true, !overBrand.length, `${tag} ${JSON.stringify(overBrand)} in ${list()}`);
  if (!s.category) {
    const overCat = Object.entries(perCat).filter(([, n]) => n > RANK_WEIGHTS.maxPerCategory);
    check(b, `max ${RANK_WEIGHTS.maxPerCategory} per category before backfill (no category asked)`, true, !overCat.length, `${tag} ${JSON.stringify(overCat)} in ${list()}`);
  }
  if (filled.length) {
    const lastCapped = Math.max(-1, ...o.ranked.map((r, i) => (!r.backfill && !r.sponsored ? i : -1)));
    const firstFill = o.ranked.findIndex((r) => r.backfill);
    const genuine = filled.every((r) => { const p = prod(w, r.id); return (perBrand[p.brandId] ?? 0) >= RANK_WEIGHTS.maxPerBrand || (!s.category && (perCat[p.category] ?? 0) >= RANK_WEIGHTS.maxPerCategory); });
    check(b, "backfill only after every capped pick, and only over a cap", true, firstFill > lastCapped && genuine, `${tag} ${list()}`);
  }
  if (o.result && o.ranked.length) { // a reply without cards is judged by the no-match checks instead
    const want = Math.min(resultLimit(w.ops, !!(s.age && s.category)), o.result.total, 20);
    check(b, "no room left empty while an eligible product is held back", true, o.ranked.length === want, `${tag} shown ${o.ranked.length}, expected ${want} (total ${o.result.total})`);
  }
  const limit = resultLimit(w.ops, !!(s.age && s.category));
  check(b, "result count within the limit", true, o.ranked.length <= limit, `${tag} ${o.ranked.length} > ${limit}`);
  const spons = o.ranked.filter((r) => r.sponsored);
  check(b, "sponsored: at most 1, labelled, current window", true, spons.length <= 1 && spons.every((r) => (prod(w, r.id).sponsored?.until ?? "") >= today), `${tag} ${spons.map((r) => r.id).join(",")}`);
  if (c.expect.neverSponsored) check(b, "sponsored: never for expired or non-qualifying", true, !spons.some((r) => c.expect.neverSponsored!.includes(r.id)), `${tag} ${spons.map((r) => r.id).join(",")}`);

  // Reported: reason tag priority on every card.
  for (const r of o.ranked) {
    const want = expectedTag(w, prod(w, r.id), s);
    check(b, "reason tag follows priority", false, r.reason?.tag === want, `${tag} ${r.id}: got ${r.reason?.tag}, expected ${want}`);
  }

  // Per-case expectations.
  const e = c.expect;
  if (e.count !== undefined) check(b, "expected result count", false, o.ranked.length === e.count, `${tag} ${o.ranked.length} ≠ ${e.count}`);
  if (e.minCount !== undefined) check(b, "expected result count", false, o.ranked.length >= e.minCount, `${tag} ${o.ranked.length} < ${e.minCount}`);
  if (e.relaxPills) {
    const relax = o.pills.filter((l) => /^(Any budget|Any category|Not just personalisable)/.test(l));
    check(b, "no match offers relax pills, not a dead end", true, !o.ranked.length && relax.length > 0, `${tag} ${o.ranked.length} results, pills: ${o.pills.join(" | ")}`);
  }
  if (e.budgetStep) {
    const asked = c.expectSlots?.budget!;
    const next = BUDGETS[BUDGETS.indexOf(asked) + 1];
    check(b, "no match steps the budget up one cap", true, o.ranked.length > 0 && s.budget === next && /Here are options up to/.test(o.reply ?? ""), `${tag} budget now ${s.budget}, ${o.ranked.length} results: ${(o.reply ?? "").slice(0, 90)}`);
  }
  if (e.topInterest && o.ranked.length) {
    const top = o.ranked.find((r) => !r.sponsored) ?? o.ranked[0];
    const best = Math.max(...o.ranked.map((r) => overlap(prod(w, r.id), s)));
    check(b, "top result has the highest interest overlap", false, overlap(prod(w, top.id), s) === best, `${tag} top ${top.id} overlap ${overlap(prod(w, top.id), s)}, best ${best}`);
  }
  if (e.repeat) {
    const first = o.ranked.map((r) => r.id).join();
    const second = (o.second ?? []).map((r) => r.id).join();
    if ((o.result?.total ?? 0) > o.ranked.length) check(b, "repeat query changes the order", false, first !== second, `${tag} same order twice: ${first}`);
    else if (verbose) console.log(`   ${tag} repeat not checked: every match already fits (${o.result?.total})`);
  }
  if (e.wideLimit && o.result) {
    const uncapped = search(w, s, [], { ...RANK_WEIGHTS, maxPerBrand: 99 }).ranked;
    const most = Math.max(0, ...Object.values(uncapped.reduce((m: Record<string, number>, r) => { const k = prod(w, r.id).brandId; m[k] = (m[k] ?? 0) + 1; return m; }, {})));
    if (verbose || offset === 0) console.log(`   ${tag} brand cap ${most > RANK_WEIGHTS.maxPerBrand ? `bit: without it one brand would take ${most} of ${uncapped.length}` : "did not bite"}`);
  }
  if (e.sponsoredShown) {
    const hit = o.ranked.find((r) => r.id === e.sponsoredShown);
    check(b, "qualifying sponsored product shown (merit or paid slot)", false, !!hit, `${tag} ${e.sponsoredShown} not in ${o.ranked.map((r) => r.id).join(",")}`);
    if (hit && (verbose || offset === 0)) console.log(`   ${tag} ${e.sponsoredShown} shown ${hit.sponsored ? "in the paid slot (labelled)" : "on merit (no paid slot used)"}`);
  }
  return o;
}

function boundaryOnly(w: Data, c: RankCase, o: Outcome, b: Board, tag: string): Outcome {
  const e = c.expect;
  const s = o.slots;
  if (e.boundary) {
    const ids = o.ranked.map((r) => r.id);
    const room = (o.result?.total ?? 0) <= 20;
    const ok = room && e.boundary.in.length > 0 && e.boundary.in.every((id) => ids.includes(id)) && !e.boundary.out.some((id) => ids.includes(id));
    check(b, "budget boundary: at the cap in, one rupee over out", true, ok, `${tag} cap ${s.budget}: in ${e.boundary.in.join(",")} out ${e.boundary.out.join(",")} got ${ids.join(",")}${room ? "" : " (more than 20 matches: case invalid)"}`);
  }
  return o;
}

// ---------- diversity-cap cost (REPORTED only; finding F5) ----------
// Re-runs each query on the same data with the brand cap off, the category cap off, and both off, and compares
// with the real result. Nothing here fails the run, and the caps themselves are not changed. Since D33 the real
// result backfills, so "short" should be 0; byBrand/byCat still count what the caps reorder or push to the tail.
interface CapRow { id: string; limit: number; eligible: number; shown: number; uncapped: number; byBrand: number; byCat: number; topBrand: string; filled: number }
let capRows: CapRow[] = [];
function capCost(w: Data, c: RankCase, s: Slots, offset: number) {
  const ids = (x: SearchResult) => x.ranked.map((r) => r.id);
  const real = search(w, s, [], RANK_WEIGHTS);
  const noBrand = search(w, s, [], { ...RANK_WEIGHTS, maxPerBrand: 99 });
  const noCat = search(w, s, [], { ...RANK_WEIGHTS, maxPerCategory: 99 });
  const none = search(w, s, [], { ...RANK_WEIGHTS, maxPerBrand: 99, maxPerCategory: 99 });
  const removed = (x: SearchResult) => ids(x).filter((id) => !ids(real).includes(id)).length;
  // Which brand owns most of the eligible products (oracle filters, not search's own code).
  const per: Record<string, number> = {};
  for (const p of w.products) if (!hiddenWhy(w, p, offset) && !filterWhy(p, s)) per[p.brandId] = (per[p.brandId] ?? 0) + 1;
  const top = Object.entries(per).sort((a, b) => b[1] - a[1])[0];
  capRows.push({ id: c.id, limit: real.limit, eligible: real.total, shown: real.ranked.length, uncapped: none.ranked.length, byBrand: removed(noBrand), byCat: removed(noCat), topBrand: top ? `${top[0]} ${top[1]}/${real.total}` : "-", filled: real.ranked.filter((r) => r.backfill).length });
}

// ---------- drop-out schedule ----------
const NO_BRAND_PHOTO = "no product with expired authorisation, missing photo or missing brand appears";
function dropOuts(d: Data, offset: number, b: Board) {
  // The same property over the whole catalogue: no such product is visible anywhere (search, product page, lists).
  for (const p of d.products) { const bp = brandPhotoWhy(d, p); if (bp) check(b, NO_BRAND_PHOTO, true, !visibility(d, p).visible, `+${offset} ${p.id} visible although ${bp}`); }
  const vis = (id: string) => visibility(d, prod(d, id)).visible;
  for (const id of SYN.stale) check(b, "stale products drop out at +10 exactly", true, vis(id) === offset < 10, `${id} visible=${vis(id)} at +${offset}`);
  for (const id of SYN.expiring) check(b, "expiring products drop out at +26 exactly", true, vis(id) === offset < 26, `${id} visible=${vis(id)} at +${offset}`);
  const expected = d.products.filter((p) => p.synthetic && p.status === "published" && !SYN.claimNoEvidence.includes(p.id) && !(offset >= 10 && SYN.stale.includes(p.id)) && !(offset >= 26 && SYN.expiring.includes(p.id))).map((p) => p.id).sort().join();
  const actual = d.products.filter((p) => p.synthetic && vis(p.id)).map((p) => p.id).sort().join();
  check(b, "nothing else drops out (visible synthetic set as designed)", true, expected === actual, `+${offset}: expected ${expected.split(",").length}, visible ${actual.split(",").length}`);
}

// ---------- main ----------
let hardFails = 0;
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "n/a");
const finals: Record<string, Slots> = {};
console.log(`Ranking evaluation: ${RANKING_CASES.length} cases × offsets ${OFFSETS.map((o) => "+" + o).join(", ")}; catalogue ${BASE.products.length} products (${BASE.products.filter((p) => p.synthetic).length} synthetic, DUMMY).`);
for (const offset of OFFSETS) {
  const d = dataAt(offset);
  const b: Board = new Map();
  const impressions: Record<string, number> = {};
  dropOuts(d, offset, b);
  capRows = [];
  let zero = 0;
  for (const c of RANKING_CASES) {
    const o = evaluate(d, offset, c, b, impressions);
    if (!o.ranked.length) zero++;
    if (offset === 0) finals[c.id] = o.slots;
  }
  console.log(`\n=== Offset +${offset} days (demo today ${todayOf(d)}) ===`);
  console.log("  " + "property".padEnd(60) + "kind      pass");
  for (const [name, t] of b) {
    const failed = t.pass < t.total;
    if (failed && t.hard) hardFails += t.total - t.pass;
    console.log(`  ${(failed ? (t.hard ? "✗ " : "△ ") : "✓ ") + name.padEnd(58)}${(t.hard ? "HARD" : "reported").padEnd(10)}${t.pass}/${t.total} (${pct(t.pass, t.total)})`);
    if (failed) for (const f of t.fails.slice(0, verbose ? 99 : 6)) console.log(`        ${f}`);
    if (failed && t.fails.length > 6 && !verbose) console.log(`        … ${t.fails.length - 6} more (--verbose)`);
  }
  const x = structuredClone(d);
  x.impressions = impressions;
  const ex = exposure(x);
  const warnAt = d.ops.exposureWarnPct ?? 50;
  console.log(`  Zero-result queries: ${zero}/${RANKING_CASES.length} (${pct(zero, RANKING_CASES.length)}) [reported]`);
  {
    const short = capRows.filter((r) => r.uncapped > r.shown).sort((a, b) => b.uncapped - b.shown - (a.uncapped - a.shown) || a.id.localeCompare(b.id));
    const sum = (k: "byBrand" | "byCat") => capRows.reduce((n, r) => n + r[k], 0);
    console.log(`  Diversity caps [reported]: brand cap removed ${sum("byBrand")} products across ${capRows.filter((r) => r.byBrand).length} queries; category cap removed ${sum("byCat")} across ${capRows.filter((r) => r.byCat).length}; ${short.length}/${capRows.length} queries end short of their limit because of the caps (${short.reduce((n, r) => n + r.uncapped - r.shown, 0)} results in all).`);
    const fills = capRows.filter((r) => r.filled);
    console.log(`    Backfill (D33) added ${fills.reduce((n, r) => n + r.filled, 0)} cards across ${fills.length} queries: ${fills.map((r) => `${r.id} +${r.filled}`).join(", ") || "none"}.`);
    for (const r of short.slice(0, 5)) console.log(`    ${r.id.padEnd(26)} shown ${r.shown}/${r.limit} (${r.uncapped} without caps; ${r.eligible} eligible); brand cap −${r.byBrand}, category cap −${r.byCat}; top brand ${r.topBrand}`);
    const swapped = capRows.filter((r) => (r.byBrand || r.byCat) && r.uncapped <= r.shown).map((r) => r.id);
    if (swapped.length) console.log(`    Caps changed which products show, but the list stayed full: ${swapped.join(", ")}`);
    const alder = capRows.find((r) => r.id === "brand-building-4-wide");
    if (alder) console.log(`    Example, 3-5 building (room for ${alder.limit}): shown ${alder.shown} (${alder.filled} by backfill), ${alder.uncapped} without caps, ${alder.eligible} eligible; top brand ${alder.topBrand}.`);
  }
  console.log(`  Top-5 impression share: ${(ex.topShare * 100).toFixed(1)}% of ${ex.total} cards (warn above ${warnAt}%: ${ex.warn ? "WOULD WARN" : "ok"}) [reported]`);
  if (offset === 0) {
    console.log("  10 most-shown products:");
    Object.entries(impressions).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).forEach(([id, n], i) => console.log(`    ${String(i + 1).padStart(2)}. ${id.padEnd(22)} ${String(n).padStart(3)}  ${prod(d, id).name} (${prod(d, id).brandId})`));
    const thin = ex.grid.filter((g) => g.low).map((g) => `${bandLabel(g.band).replace(" years", "")} ${CATEGORIES[g.category]} (${g.n})`);
    console.log(`  Thin cells (< ${d.ops.minPerCell ?? 3} live products): ${thin.length}\n    ${thin.join("; ")}`);
  }
}

if (compareAt >= 0) {
  const d = dataAt(0);
  const diff = Object.keys(ALT).filter((k) => ALT[k as keyof RankWeights] !== RANK_WEIGHTS[k as keyof RankWeights]).map((k) => `${k} ${RANK_WEIGHTS[k as keyof RankWeights]} → ${ALT[k as keyof RankWeights]}`);
  console.log(`\n=== Compare (offset +0): ${diff.join(", ") || "no difference"} ===`);
  let changed = 0;
  for (const c of RANKING_CASES) {
    const s = finals[c.id];
    const a = search(d, s, [], RANK_WEIGHTS).ranked.slice(0, 3).map((r) => r.id);
    const z = search(d, s, [], ALT).ranked.slice(0, 3).map((r) => r.id);
    if (a.join() !== z.join()) { changed++; console.log(`  ${c.id.padEnd(26)} ${a.join(",").padEnd(40)} → ${z.join(",")}`); }
  }
  console.log(`  ${changed}/${RANKING_CASES.length} queries changed their top 3. Default weights unchanged (provisional).`);
}

console.log(hardFails ? `\n${hardFails} HARD CHECK(S) FAILED` : "\nALL HARD CHECKS PASS");
process.exit(hardFails ? 1 : 0);
