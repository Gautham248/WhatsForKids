// Labelled ranking cases for scripts/ranking-eval.ts (npm run test:ranking).
// Expectations are checkable PROPERTIES, never exact product lists, so they survive catalogue changes.
// Every case also gets the universal checks (including "reason tag follows the priority interest > gift >
// budget > skill > age_fit") in ranking-eval.ts (filters, visibility, diversity caps,
// result limit, sponsored rules). Written against the synthetic catalogue; see docs/docs/04-ranking-and-gate.md.
//
// Text cases run through the real chat path (runTurn) with the model switched off, so the no-match budget
// step and the relax pills are tested too. `expectSlots` pins what the rules parser must read; if it reads
// something else the case is reported as invalid (it no longer tests what its label says).
// Slot cases call search() directly.

import { Band, Slots, bandOf } from "@wfk/core/types";
import { makeSyntheticProducts } from "@wfk/core/demo-data/synthetic";

export interface Expect {
  /** Exact number of results expected (reported; the limit itself is a hard check for every case). */
  count?: number;
  /** At least this many results (reported). */
  minCount?: number;
  /** Results must be empty and the reply must offer relax pills, not a dead end (hard). */
  relaxPills?: boolean;
  /** No match at the asked budget: the chat must step the budget up one cap and show results (hard). */
  budgetStep?: boolean;
  /** Top result has the highest interest overlap among the results (reported). */
  topInterest?: boolean;
  /** Send the same text twice in one chat: the order must change when more matches exist than fit (reported). */
  repeat?: boolean;
  /** Boundary: price filter in isolation (limit 20, diversity caps off), these ids must appear and these must not (hard). */
  boundary?: { in: string[]; out: string[] };
  /** Brand-heavy cell: at most 2 per brand even with the limit raised to 12 (hard; universal cap re-checked). */
  wideLimit?: boolean;
  /** Sponsored: this qualifying sponsored product is shown, on merit or in the paid slot (reported). */
  sponsoredShown?: string;
  /** Ids that must never carry the sponsored label (hard). */
  neverSponsored?: string[];
}
export interface RankCase {
  id: string;
  group: string;
  text?: string;
  slots?: Slots;
  expectSlots?: Partial<Slots>;
  expect: Expect;
}

/** The cases for a catalogue built at `base`. The parity test (backend/test/parity) passes its fixed instant T0. */
export function makeRankingCases(base: Date): RankCase[] {
const syn = makeSyntheticProducts(base);
const cases = syn.cases;
const byId = (id: string) => syn.products.find((p) => p.id === id)!;
/** Boundary product ids in one cell at given prices. */
const at = (band: Band, category: string, prices: number[]) =>
  cases.boundary.filter((id) => byId(id).category === category && bandOf(byId(id).ageMin) === band && prices.includes(byId(id).price));
const spon = byId(cases.sponsoredValid[0]);
const sponExpired = byId(cases.sponsoredExpired[0]);

return [
  // 1. Age + category: a specific request expects 3 results.
  { id: "spec-building-4", group: "age+category", text: "building toys for a 4 year old", expectSlots: { age: "3-5", category: "building" }, expect: { count: 3 } },
  { id: "spec-pretend-5", group: "age+category", text: "pretend play for a 5 year old", expectSlots: { age: "3-5", category: "pretend" }, expect: { count: 3 } },
  { id: "spec-stem-7", group: "age+category", text: "science kits for a 7 year old", expectSlots: { age: "6-8", category: "stem" }, expect: { count: 3 } },
  { id: "spec-art-6", group: "age+category", text: "art and craft for a 6 year old", expectSlots: { age: "6-8", category: "art" }, expect: { count: 3 } },
  { id: "spec-sensory-1", group: "age+category", text: "sensory toys for a 1 year old", expectSlots: { age: "0-2", category: "sensory" }, expect: { count: 3 } },
  { id: "spec-puzzles-10", group: "age+category", text: "puzzles for a 10 year old", expectSlots: { age: "9-12", category: "puzzles" }, expect: { count: 3 } },
  { id: "spec-books-3", group: "age+category", text: "books for a 3 year old", expectSlots: { age: "3-5", category: "books" }, expect: { count: 3 } },

  // 2. Age only: vague, up to 6.
  { id: "vague-2", group: "age only", text: "something for a 2 year old", expectSlots: { age: "0-2" }, expect: { count: 6 } },
  { id: "vague-7", group: "age only", text: "toys for a 7 year old", expectSlots: { age: "6-8" }, expect: { count: 6 } },
  { id: "vague-11", group: "age only", text: "something for an 11 year old", expectSlots: { age: "9-12" }, expect: { count: 6 } },
  { id: "vague-13", group: "age only", text: "something for a 13 year old", expectSlots: { age: "13+" }, expect: { minCount: 3 } },

  // 3. Interest-led.
  { id: "int-dino-4-1000", group: "interest", text: "4yo loves dinosaurs under 1000", expectSlots: { age: "3-5", budget: 1000, interests: ["dinosaurs"] }, expect: { minCount: 1, topInterest: true } },
  { id: "int-space-6", group: "interest", text: "6 year old who loves space", expectSlots: { age: "6-8", interests: ["space"] }, expect: { minCount: 1, topInterest: true } },
  { id: "int-animals-vehicles-3", group: "interest", text: "3 year old who likes animals and vehicles", expectSlots: { age: "3-5", interests: ["animals", "vehicles"] }, expect: { count: 6, topInterest: true } },
  { id: "int-music-8", group: "interest", text: "8 year old into music", expectSlots: { age: "6-8", category: "music" }, expect: { minCount: 1, topInterest: true } },
  { id: "int-slots-building-9", group: "interest", slots: { age: "9-12", interests: ["building", "stories"] }, expect: { count: 6, topInterest: true } },

  // 4. Gift / occasion.
  { id: "gift-birthday-5", group: "gift", text: "birthday gift for a 5 year old", expectSlots: { age: "3-5", recipient: "gift", occasion: "birthday" }, expect: { count: 6 } },
  { id: "gift-return-6-500", group: "gift", text: "return gifts for 6 year olds under 500", expectSlots: { age: "6-8", budget: 500, recipient: "gift" }, expect: { minCount: 1 } },
  { id: "gift-festival-9", group: "gift", text: "festival gift for a 9 year old", expectSlots: { age: "9-12", recipient: "gift", occasion: "festival" }, expect: { count: 6 } },
  { id: "gift-nephew-3", group: "gift", text: "gift for my 3 year old nephew", expectSlots: { age: "3-5", recipient: "gift" }, expect: { count: 6 } },

  // 5. Budget boundaries (price filter in isolation: limit 20, diversity caps off; then exact ids are checked).
  { id: "bound-pretend-500", group: "budget boundary", slots: { age: "3-5", category: "pretend", budget: 500 }, expect: { boundary: { in: at("3-5", "pretend", [499, 500]), out: at("3-5", "pretend", [501, 999, 1000, 1001]) } } },
  { id: "bound-pretend-1000", group: "budget boundary", slots: { age: "3-5", category: "pretend", budget: 1000 }, expect: { boundary: { in: at("3-5", "pretend", [499, 500, 501, 999, 1000]), out: at("3-5", "pretend", [1001]) } } },
  { id: "bound-sensory-500", group: "budget boundary", slots: { age: "0-2", category: "sensory", budget: 500 }, expect: { boundary: { in: at("0-2", "sensory", [499]), out: at("0-2", "sensory", [501, 1000, 1001]) } } },
  { id: "bound-sensory-1000", group: "budget boundary", slots: { age: "0-2", category: "sensory", budget: 1000 }, expect: { boundary: { in: at("0-2", "sensory", [499, 501, 1000]), out: at("0-2", "sensory", [1001]) } } },
  { id: "bound-stem-2000", group: "budget boundary", slots: { age: "6-8", category: "stem", budget: 2000 }, expect: { boundary: { in: at("6-8", "stem", [1999, 2000]), out: at("6-8", "stem", [2001, 4999, 5000, 5001]) } } },
  { id: "bound-stem-5000", group: "budget boundary", slots: { age: "6-8", category: "stem", budget: 5000 }, expect: { boundary: { in: at("6-8", "stem", [1999, 2000, 2001, 4999, 5000]), out: at("6-8", "stem", [5001]) } } },
  { id: "bound-text-pretend-500", group: "budget boundary", text: "pretend play for a 4 year old under 500", expectSlots: { age: "3-5", category: "pretend", budget: 500 }, expect: { minCount: 1 } },

  // 6. Thin cells: no products at all; expect relax pills, never a dead end.
  { id: "thin-soft-13", group: "thin cell", text: "soft toys for a 13 year old", expectSlots: { age: "13+", category: "soft" }, expect: { relaxPills: true } },
  { id: "thin-stem-1", group: "thin cell", text: "science kits for a 1 year old", expectSlots: { age: "0-2", category: "stem" }, expect: { relaxPills: true } },
  { id: "thin-sensory-10", group: "thin cell", text: "sensory toys for a 10 year old", expectSlots: { age: "9-12", category: "sensory" }, expect: { relaxPills: true } },
  { id: "thin-soft-7", group: "thin cell", text: "soft toys for a 7 year old", expectSlots: { age: "6-8", category: "soft" }, expect: { relaxPills: true } },

  // 7. Brand-heavy category (Alder has 7 of the 3-5 building products).
  { id: "brand-building-4-wide", group: "brand-heavy", slots: { age: "3-5", category: "building" }, expect: { wideLimit: true, minCount: 6 } },
  { id: "brand-building-4-vague", group: "brand-heavy", slots: { age: "3-5", interests: ["building"] }, expect: { count: 6 } },

  // 8. Repeated query in one chat: already-shown demotion must change the order.
  { id: "repeat-building-4", group: "repeat", text: "building toys for a 4 year old", expectSlots: { age: "3-5", category: "building" }, expect: { repeat: true } },
  { id: "repeat-vague-4", group: "repeat", text: "something for a 4 year old", expectSlots: { age: "3-5" }, expect: { repeat: true } },
  { id: "repeat-art-7", group: "repeat", text: "art and craft for a 7 year old", expectSlots: { age: "6-8", category: "art" }, expect: { repeat: true } },

  // 9. Sponsored: at most 1, labelled, only if it qualifies.
  { id: "spon-valid", group: "sponsored", slots: { age: bandOf(spon.ageMin), category: spon.category }, expect: { sponsoredShown: spon.id } },
  { id: "spon-valid-vague", group: "sponsored", slots: { age: bandOf(spon.ageMin) }, expect: { sponsoredShown: spon.id } },
  { id: "spon-expired", group: "sponsored", slots: { age: bandOf(sponExpired.ageMin), category: sponExpired.category }, expect: { neverSponsored: [sponExpired.id] } },
  { id: "spon-gear-set", group: "sponsored", text: "science kits for a 6 year old", expectSlots: { age: "6-8", category: "stem" }, expect: { count: 3 } },
  { id: "spon-wrong-age", group: "sponsored", slots: { age: spon.ageMin >= 72 ? "0-2" : "13+", category: spon.category }, expect: { neverSponsored: [spon.id] } },

  // 10. Personalisable.
  { id: "pers-gift-4", group: "personalisable", text: "personalised gift for a 4 year old", expectSlots: { age: "3-5", personalisable: true }, expect: { minCount: 1 } },
  { id: "pers-name-2", group: "personalisable", text: "something with their name on it for a 2 year old", expectSlots: { age: "0-2", personalisable: true }, expect: {} },

  // 11. No match: step the budget up one cap, else offer relax pills.
  { id: "nomatch-step-puzzles-1", group: "no-match", text: "puzzles for a 1 year old under 500", expectSlots: { age: "0-2", category: "puzzles", budget: 500 }, expect: { budgetStep: true } },
  { id: "nomatch-step-music-7", group: "no-match", text: "music toys for a 7 year old under 500", expectSlots: { age: "6-8", category: "music", budget: 500 }, expect: { budgetStep: true } },
  { id: "nomatch-step-books-13", group: "no-match", text: "books for a 13 year old under 1000", expectSlots: { age: "13+", category: "books", budget: 1000 }, expect: { budgetStep: true } },
  { id: "nomatch-pills-art-1", group: "no-match", text: "art and craft for a 1 year old under 500", expectSlots: { age: "0-2", category: "art", budget: 500 }, expect: { relaxPills: true } },
  { id: "nomatch-pills-stem-13", group: "no-match", text: "science kits for a 13 year old under 500", expectSlots: { age: "13+", category: "stem", budget: 500 }, expect: { relaxPills: true } },
];
}

export const RANKING_CASES: RankCase[] = makeRankingCases(new Date());
