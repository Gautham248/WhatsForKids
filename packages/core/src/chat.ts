// The parent-lane turn logic as one pure function, so it is easy to read and test.
// Raw text lives only in this in-memory chat object. Only coded slots are ever persisted.

import { Band, BudgetCap, BUDGETS, CATEGORIES, ChildProfile, Data, Gender, Ops, HistoryEntry, INTERESTS, Occasion, Recipient, Slots, bandLabel, budgetLabel, BANDS } from "./types";
import { askFor, describeSlots, llmCost, llmParse, mergeModelBelowRules, mergeSlots, missingSlots, needsLlm, relatedSearch, rulesParse, validateModelSlots, Parse } from "./parser";
import { certSearchCatalogue, searchCatalogue, SearchResult } from "./rank";
import { CatalogueSnapshot, snapshotFromData } from "./snapshot";

export type Act =
  | { t: "age"; band: Band }
  | { t: "cat"; cat: string }
  | { t: "budget"; cap: BudgetCap }
  | { t: "interest"; i: string }
  | { t: "recipient"; r: Recipient }
  | { t: "gender"; g: Gender }
  | { t: "occasion"; o: Occasion }
  | { t: "multi"; acts: Act[] }
  | { t: "relax"; what: "budget" | "category" | "personalisable" }
  | { t: "personal" }
  | { t: "profile"; id?: string }
  | { t: "load"; slots: Slots }
  | { t: "reset" }
  | { t: "login" }
  | { t: "text"; text: string };
export interface Pill {
  label: string;
  act: Act;
  kind?: "try";
}
/** A set of related pills the user can pick from before applying. "one" = pick at most one, "many" = up to max. */
export interface PillGroup {
  key: string;
  label: string;
  mode: "one" | "many";
  max?: number;
  pills: Pill[];
}
export interface CardInfo {
  sponsored?: boolean;
  reason?: string;
  tag?: string;
  note?: string;
}
export interface Msg {
  id: number;
  role: "user" | "bot";
  text: string;
  cards?: string[];
  cardInfo?: Record<string, CardInfo>;
  pills?: Pill[];
  groups?: PillGroup[];
  hint?: string;
}
export interface TurnInfo {
  path: "text-rules" | "text-llm" | "pill" | "guard";
  why: string;
  input?: string;
  picked?: string[];
  intent?: string;
  before: Slots;
  parsed?: Slots;
  after: Slots;
  result?: SearchResult;
  llm?: { mode: "simulated" | "real"; tin: number; tout: number; costRs: number; notes: string[] };
  /** What the parser understood beyond the slots. Memory only, never stored. */
  parse?: Pick<Parse, "confidence" | "excluded" | "conflicts" | "corrections" | "fixes">;
  costRs: number;
  notes: string[];
}
export interface Chat {
  msgs: Msg[];
  slots: Slots;
  shown: string[];
  typed: number;
  pillTaps: number;
  sessionCost: number;
  llmCalls: number;
  ruleTurns: number;
  pillTurns: number;
  seq: number;
  info?: TurnInfo;
}

export const TRY: Pill[] = [
  { label: "gift for my 4 year old niece who loves dinosaurs, under 1000", act: { t: "text", text: "gift for my 4 year old niece who loves dinosaurs, under 1000" }, kind: "try" },
  { label: "five yr old likes dinasaurs", act: { t: "text", text: "five yr old likes dinasaurs" }, kind: "try" },
  { label: "ISI certified wooden toys for a 2 year old", act: { t: "text", text: "ISI certified wooden toys for a 2 year old" }, kind: "try" },
  { label: "books under 300 for a 3 year old", act: { t: "text", text: "books under 300 for a 3 year old" }, kind: "try" },
  { label: "my toddler has tantrums at bedtime", act: { t: "text", text: "my toddler has tantrums at bedtime" }, kind: "try" },
];
const OCCASION_LABEL: Record<Occasion, string> = { birthday: "Birthday", festival: "Festival", return_gift: "Return gift" };

export function actLabel(a: Act): string {
  switch (a.t) {
    case "age": return bandLabel(a.band).replace(" years", "");
    case "cat": return CATEGORIES[a.cat];
    case "budget": return budgetLabel(a.cap);
    case "interest": return `Loves ${INTERESTS[a.i].toLowerCase()}`;
    case "recipient": return a.r === "gift" ? "It's a gift" : "For my child";
    case "gender": return a.g === "boy" ? "Boy" : "Girl";
    case "occasion": return OCCASION_LABEL[a.o];
    case "relax": return a.what === "personalisable" ? "Not just personalisable" : `Any ${a.what === "budget" ? "budget" : "category"}`;
    case "personal": return "Can be personalised";
    case "profile": return "Use a child profile";
    case "load": return "Re-run a saved search";
    case "login": return "Sign in";
    case "multi": return a.acts.map(actLabel).join(" · ");
    case "reset": return "Start over";
    case "text": return a.text;
  }
}

/** Apply one coded tap to the slot object. No parsing, no model. */
function applyAct(children: TurnContext["childProfiles"], s: Slots, a: Act): Slots {
  switch (a.t) {
    case "age": return mergeSlots(s, { age: a.band });
    case "cat": return mergeSlots(s, { category: a.cat });
    case "budget": return mergeSlots(s, { budget: a.cap });
    case "interest": return mergeSlots(s, { interests: [a.i] });
    case "recipient": return mergeSlots(s, { recipient: a.r });
    case "gender": return mergeSlots(s, { gender: a.g });
    case "occasion": return mergeSlots(s, { occasion: a.o, recipient: "gift" }); // an occasion implies a gift
    case "relax": return mergeSlots(s, {}, [a.what]);
    case "personal": return mergeSlots(s, { personalisable: true });
    case "load": return { ...a.slots };
    case "profile": {
      const c = children.find((x) => x.id === a.id) ?? (children.length === 1 ? children[0] : undefined);
      return c ? { ...mergeSlots(s, { age: c.ageBand, recipient: "own" }), interests: c.interests.slice(0, 2).length ? c.interests.slice(0, 2) : s.interests } : s;
    }
    case "multi": {
      // Interests picked together replace the old ones (up to 2) instead of being pushed out one by one.
      const ints = a.acts.filter((x): x is { t: "interest"; i: string } => x.t === "interest").map((x) => x.i);
      let next = s;
      for (const x of a.acts) if (x.t !== "interest") next = applyAct(children, next, x);
      if (ints.length) next = { ...next, interests: [...new Set(ints)].slice(0, 2) };
      return next;
    }
    default: return s;
  }
}

const ageGroup = (): PillGroup => ({ key: "age", label: "Age", mode: "one", pills: BANDS.map((b) => ({ label: bandLabel(b).replace(" years", ""), act: { t: "age", band: b } as Act })) });
const budgetGroup = (): PillGroup => ({ key: "budget", label: "Budget", mode: "one", pills: BUDGETS.map((c) => ({ label: budgetLabel(c), act: { t: "budget", cap: c } as Act })) });
const recipientGroup = (): PillGroup => ({ key: "recipient", label: "Who it's for", mode: "one", pills: [{ label: "It's a gift", act: { t: "recipient", r: "gift" } }, { label: "For my child", act: { t: "recipient", r: "own" } }] });
const genderGroup = (): PillGroup => ({ key: "gender", label: "Boy or girl", mode: "one", pills: [{ label: "Boy", act: { t: "gender", g: "boy" } }, { label: "Girl", act: { t: "gender", g: "girl" } }] });
const occasionGroup = (): PillGroup => ({ key: "occasion", label: "Occasion", mode: "one", pills: (Object.keys(OCCASION_LABEL) as Occasion[]).map((o) => ({ label: OCCASION_LABEL[o], act: { t: "occasion", o } as Act })) });
const interestGroup = (ids: string[]): PillGroup => ({ key: "interests", label: "They like", mode: "many", max: 2, pills: ids.map((i) => ({ label: INTERESTS[i], act: { t: "interest", i } as Act })) });
const categoryGroup = (ids: string[]): PillGroup => ({ key: "category", label: "Kind of thing", mode: "one", pills: ids.map((c) => ({ label: CATEGORIES[c], act: { t: "cat", cat: c } as Act })) });

/** Interests that actually occur in the live catalogue for what is already known (age, category), most common
 * first. Only visible products count (D34), so a pill never offers something a parent can't be shown. */
function relevantInterests(snap: CatalogueSnapshot, s: Slots, from?: string[]): string[] {
  const live = snap.products;
  const pool = from ? live.filter((p) => from.includes(p.id)) : live.filter((p) => !s.category || p.category === s.category);
  const n: Record<string, number> = {};
  pool.forEach((p) => p.interests.forEach((i) => (n[i] = (n[i] ?? 0) + 1)));
  return Object.keys(n).filter((i) => INTERESTS[i] && !(s.interests ?? []).includes(i)).sort((a, b) => n[b] - n[a]);
}

/** The follow-up pill groups: one per missing detail, plus refinements drawn from the current results. */
function followUpGroups(snap: CatalogueSnapshot, s: Slots, resultIds?: string[]): PillGroup[] {
  const g: PillGroup[] = [];
  if (!s.age) g.push(ageGroup());
  if (!s.budget) g.push(budgetGroup());
  const ints = relevantInterests(snap, s, resultIds);
  const fill = ints.length < 4 ? relevantInterests(snap, s).filter((i) => !ints.includes(i)) : [];
  const intIds = [...ints, ...fill].slice(0, 6);
  if (intIds.length) g.push(interestGroup(intIds));
  if (resultIds) {
    const cats = [...new Set(resultIds.map((id) => snap.byId.get(id)?.category))].filter((c): c is string => !!c && c !== s.category).slice(0, 4);
    if (cats.length) g.push(categoryGroup(cats));
  }
  if (!s.recipient) g.push(recipientGroup());
  // Shown alongside "Who it's for" so a gift and its occasion can be picked in the same round.
  if (s.recipient !== "own" && !s.occasion) g.push(occasionGroup());
  if (!s.gender) g.push(genderGroup());
  if (!s.personalisable && snap.products.some((p) => p.personalisation))
    g.push({ key: "extras", label: "Extras", mode: "many", pills: [{ label: "Can be personalised", act: { t: "personal" } }] });
  return g;
}
const hintFor = (s: Slots) => {
  const gaps = missingSlots(s);
  const ex: Record<string, string> = { age: "she's 6", budget: "under 1000", interests: "loves space", recipient: "it's a birthday gift", gender: "for a boy" };
  return gaps.length ? `e.g. ${gaps.slice(0, 3).map((x) => ex[x]).join(", ")}` : "e.g. something for outdoors instead";
};

/** One "use profile" pill per saved child profile. Labels only ("Child 1"), never a name. */
export const profilePills = (d: { children: TurnContext["childProfiles"] }): Pill[] =>
  d.children.map((c) => ({ label: `Use ${c.label}'s profile (${bandLabel(c.ageBand).replace(" years", "")})`, act: { t: "profile", id: c.id } as Act }));

const agePills = (): Pill[] => BANDS.map((b) => ({ label: bandLabel(b).replace(" years", ""), act: { t: "age", band: b } as Act }));

const listText = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Drop excluded categories and interests from the search, and say so. Reply text is a fixed template. */
function applyExclusions(s: Slots, ex: Parse["excluded"], notes: string[]): { slots: Slots; lead: string } {
  if (!ex) return { slots: s, lead: "" };
  const next: Slots = { ...s };
  if (next.category && ex.categories.includes(next.category)) delete next.category;
  if (next.interests) {
    next.interests = next.interests.filter((i) => !ex.interests.includes(i));
    if (!next.interests.length) delete next.interests;
  }
  const names = [
    ...ex.interests.filter((i) => INTERESTS[i] && !ex.categories.includes(i)).map((i) => INTERESTS[i].toLowerCase()),
    ...ex.categories.filter((c) => CATEGORIES[c]).map((c) => CATEGORIES[c].toLowerCase()),
  ];
  let lead = names.length ? `Leaving out ${listText(names)}. ` : "";
  if (ex.other.length) {
    lead += `I can't filter out ${listText(ex.other.map((o) => `“${o}”`))} yet, so please check each product page. `;
    notes.push(`Exclusions without a filter (acknowledged, not applied): ${ex.other.join(", ")}.`);
  }
  if (names.length) notes.push(`Excluded from the search: ${names.join(", ")}.`);
  return { slots: next, lead };
}

/** Echo a guessed age or budget back as a question, with pills so a wrong guess costs one tap. Age and budget only. */
function confidenceEcho(p: Parse, s: Slots, notes: string[]): { text: string; pills: Pill[] } {
  let text = "";
  const pills: Pill[] = [];
  if (p.confidence.age === "low" && p.slots.age && s.age === p.slots.age) {
    text += `Looking at ages ${bandLabel(s.age).replace(" years", "")}. Right? If not, pick the age below. `;
    pills.push(...agePills().filter((x) => x.act.t === "age" && x.act.band !== s.age));
    notes.push(`Age ${s.age} is a guess from a life-stage word, so it is echoed back.`);
  }
  if (p.confidence.budget === "low" && p.slots.budget && s.budget === p.slots.budget) {
    text += `Using a budget ${budgetLabel(s.budget).toLowerCase()}. Change it below if that's off. `;
    pills.push(...BUDGETS.filter((b) => b !== s.budget).map((b) => ({ label: budgetLabel(b), act: { t: "budget", cap: b } as Act })));
    notes.push(`Budget ${s.budget} is a guess from a budget word, so it is echoed back.`);
  }
  return { text, pills };
}

export function initialChat(): Chat {
  return {
    msgs: [
      {
        id: 1,
        role: "bot",
        text: "Hi! I find toys, books and gifts for children aged 0–14 from a small, hand-checked catalogue. Tell me about the child: their age, what they like, your budget. Type it, pick a few options below, or try an example.",
        groups: [ageGroup(), genderGroup()],
        pills: TRY,
      },
    ],
    slots: {},
    shown: [],
    typed: 0,
    pillTaps: 0,
    sessionCost: 0,
    llmCalls: 0,
    ruleTurns: 0,
    pillTurns: 0,
    seq: 1,
  };
}

export interface TurnOut {
  chat: Chat;
  shownIds?: string[]; // product ids put on cards this turn, for impression counting
  llmCostRs: number;
  history?: HistoryEntry;
}

/** What the real model route sent back for this message, or why it failed. `raw` is checked again here. */
export type ModelEvent = { raw: unknown; tokensIn: number; tokensOut: number } | { failed: string };
// deviceCapped: the store says this guest device has used up today's typed messages (counted across chats).
// model: only present when the store called /api/parse (Ops switch on "Real").
export type TurnEvent = { kind: "text"; text: string; acts?: Act[]; deviceCapped?: boolean; model?: ModelEvent } | { kind: "act"; act: Act };

const cleanText = (raw: string) => raw.trim().slice(0, 300);

/** Before a typed turn: would the rules hand this message to the real model? Pure; the store uses it to decide on a fetch. */
/** What a turn needs to know about the person and the settings. The demo derives it from Data; the backend from the request and ops_setting. */
export type TurnContext = {
  signedIn: boolean;
  settings: Pick<Ops, "guestCap" | "userCap" | "guestDailyCap" | "llmDisabled" | "parserModel" | "limitSpecific" | "limitVague" | "sponsoredOn">;
  /** Saved child profiles: age band and interests only. Empty unless signed in and the feature is on. */
  childProfiles: readonly Pick<ChildProfile, "id" | "label" | "ageBand" | "interests">[];
};

export const turnContextOf = (d: Data): TurnContext => ({ signedIn: !!d.user, settings: d.ops, childProfiles: d.children });

/** Before a typed turn on the demo's Data: would the rules hand this message to the real model? */
export function planTextTurn(d: Data, prev: Chat, raw: string, deviceCapped = false) {
  return planTextTurnWith(turnContextOf(d), prev, raw, deviceCapped);
}

export function planTextTurnWith(ctx: TurnContext, prev: Pick<Chat, "typed">, raw: string, deviceCapped = false): { text: string; callModel: boolean; why: string } {
  const text = cleanText(raw);
  const cap = ctx.signedIn ? ctx.settings.userCap : ctx.settings.guestCap;
  if (!text || prev.typed >= cap || (!ctx.signedIn && deviceCapped)) return { text, callModel: false, why: "guard" };
  const dec = needsLlm(rulesParse(text), text);
  const callModel = dec.llm && !ctx.settings.llmDisabled && ctx.settings.parserModel === "real";
  return { text, callModel, why: dec.why };
}

/** One chat turn on the demo's Data (builds the catalogue snapshot first). */
export function runTurn(d: Data, prev: Chat, ev: TurnEvent, now = new Date()): TurnOut {
  return runTurnWith(turnContextOf(d), snapshotFromData(d), prev, ev, now);
}

/** One chat turn over a catalogue snapshot. The same code serves the demo and the backend. */
export function runTurnWith(ctx: TurnContext, snap: CatalogueSnapshot, prev: Chat, ev: TurnEvent, now = new Date()): TurnOut {
  const chat: Chat = { ...prev, msgs: [...prev.msgs], shown: [...prev.shown] };
  const shownIds: string[] = [];
  const say = (m: Omit<Msg, "id" | "role">) => {
    if (m.cards) shownIds.push(...m.cards);
    chat.msgs.push({ id: ++chat.seq, role: "bot", ...m });
  };
  const before = { ...prev.slots, interests: prev.slots.interests ? [...prev.slots.interests] : undefined };
  const notes: string[] = [];
  let llmCostRs = 0;
  let history: HistoryEntry | undefined;
  const cap = ctx.signedIn ? ctx.settings.userCap : ctx.settings.guestCap;

  const finish = (info: Omit<TurnInfo, "before" | "after" | "costRs" | "notes"> & { costRs?: number }) => {
    chat.info = { ...info, before, after: chat.slots, costRs: info.costRs ?? 0, notes };
    chat.sessionCost += info.costRs ?? 0;
  };

  // ---- respond: ask for age, or search and show results
  const respond = (via: Omit<TurnInfo, "before" | "after" | "costRs" | "notes">, costRs = 0, lead = "", extraPills: Pill[] = []) => {
    const s = chat.slots;
    if (!s.age) {
      const profile = profilePills({ children: ctx.childProfiles });
      const more = missingSlots(s).filter((x) => x !== "age");
      const tail = more.length ? ` If you like, also tell me ${askFor(more)}.` : "";
      say({ text: `${lead}${describeSlots(s) ? `Got it: ${describeSlots(s)}. ` : ""}How old is the child?${tail} Type it, or pick below.`, groups: followUpGroups(snap, s), pills: [...extraPills, ...profile], hint: hintFor(s) });
      return finish({ ...via, costRs });
    }
    let res = searchCatalogue(snap, s, chat.shown, ctx.settings);
    let stepped = "";
    if (!res.ranked.length && s.budget && s.budget < 5000) {
      // Relax one thing at a time: try the next budget cap up before offering anything else.
      const next = BUDGETS[BUDGETS.indexOf(s.budget) + 1];
      const wider = searchCatalogue(snap, { ...s, budget: next }, chat.shown, ctx.settings);
      if (wider.ranked.length) {
        stepped = `Nothing ${budgetLabel(s.budget).replace("Up to", "under")} for ${describeSlots({ ...s, budget: undefined }) || "this search"}. Here are options ${budgetLabel(next).toLowerCase()}.`;
        notes.push(`No match at ${budgetLabel(s.budget)}; stepped the budget up one cap to ${budgetLabel(next)}.`);
        chat.slots = { ...s, budget: next };
        res = wider;
      }
    }
    if (!res.ranked.length) {
      say({
        text: `${lead}Nothing matches ${describeSlots(s)} right now. ${res.relax.length ? "I can relax one filter:" : "Try a different age, or start over."}`,
        pills: [...extraPills, ...res.relax.map((r) => ({ label: `${r.label} (${r.n} ideas)`, act: { t: "relax", what: r.patch } as Act })), { label: "Start over", act: { t: "reset" } }],
      });
      return finish({ ...via, result: res, costRs });
    }
    const info: Record<string, CardInfo> = {};
    res.ranked.forEach((r) => (info[r.id] = { reason: r.reason?.text, tag: r.reason?.tag, sponsored: r.sponsored || undefined }));
    const n = res.ranked.length;
    const gaps = missingSlots(chat.slots);
    const follow = gaps.length ? ` To narrow it down, tell me ${askFor(gaps)}. Type it, or pick as many as you like below.` : " Tap a card for details, or refine below.";
    say({
      text: `${lead}${stepped ? stepped + " " : ""}${n === 1 ? "Here is 1 idea" : `Here are ${n} ideas`} for ${describeSlots(chat.slots)}.${res.total <= n ? " That is everything that matches right now." : ""}${follow}`,
      cards: res.ranked.map((r) => r.id),
      cardInfo: info,
      groups: followUpGroups(snap, chat.slots, res.ranked.map((r) => r.id)),
      pills: [...extraPills, { label: "Start over", act: { t: "reset" } }],
      hint: hintFor(chat.slots),
    });
    res.ranked.forEach((r) => chat.shown.push(r.id));
    if (ctx.signedIn) history = { id: `h-${now.getTime()}`, at: now.toISOString(), slots: chat.slots, productIds: res.ranked.map((r) => r.id) };
    finish({ ...via, result: res, costRs });
  };

  // ---- pill / tap path: coded updates, no parsing, no model
  if (ev.kind === "act" && ev.act.t !== "text") {
    const a = ev.act;
    chat.pillTaps++;
    chat.pillTurns++;
    if (a.t === "reset") {
      const fresh = initialChat();
      return { chat: { ...fresh, typed: prev.typed, pillTaps: chat.pillTaps, sessionCost: prev.sessionCost, llmCalls: prev.llmCalls, ruleTurns: prev.ruleTurns, pillTurns: chat.pillTurns, seq: fresh.seq, info: { path: "pill", why: "reset: filters cleared", before, after: {}, costRs: 0, notes: [] } }, llmCostRs: 0 };
    }
    if (a.t === "multi" && !a.acts.length) return { chat: prev, llmCostRs: 0 };
    chat.msgs.push({ id: ++chat.seq, role: "user", text: actLabel(a) });
    if (chat.pillTaps > 40) {
      say({ text: "That's a lot of taps for one chat. Start a new chat to keep going." });
      return { chat, shownIds, llmCostRs: 0 };
    }
    chat.slots = applyAct(ctx.childProfiles, chat.slots, a);
    notes.push(a.t === "multi" ? `${a.acts.length} pills applied together in one turn as coded slot updates. Nothing to parse, no model call.` : "Pill taps send coded slot updates. Nothing to parse, no model call.");
    respond({ path: "pill", why: a.t === "multi" ? "multi-select taps, bypass the parser entirely" : "coded tap, bypasses the parser entirely", intent: "search", picked: a.t === "multi" ? a.acts.map(actLabel) : undefined });
    return { chat, shownIds, llmCostRs: 0, history };
  }

  // ---- typed text path
  const raw = ev.kind === "text" ? ev.text : (ev.act as { t: "text"; text: string }).text;
  let text = raw.trim();
  if (!text) return { chat: prev, llmCostRs: 0 };
  if (text.length > 300) {
    text = text.slice(0, 300);
    notes.push("Input trimmed to 300 characters (guard).");
  }
  const picks = ev.kind === "text" ? (ev.acts ?? []).filter((a) => a.t !== "multi" && a.t !== "text" && a.t !== "reset" && a.t !== "login") : [];
  chat.msgs.push({ id: ++chat.seq, role: "user", text: picks.length ? `${text}  (picked: ${picks.map(actLabel).join(", ")})` : text });
  if (chat.typed >= cap) {
    say({
      text: `You've reached the ${cap}-message limit for ${ctx.signedIn ? "this chat" : "guest chats"}. ${ctx.signedIn ? "" : "Sign in for a longer chat, or "}start a new chat — the pills and cards above still work.`,
      pills: [...(ctx.signedIn ? [] : [{ label: "Sign in", act: { t: "login" } as Act }]), { label: "Start over", act: { t: "reset" } }],
    });
    notes.push(`Guard: ${chat.typed}/${cap} typed turns used (guest cap ${ctx.settings.guestCap}, signed-in cap ${ctx.settings.userCap}). No parsing, no model call.`);
    finish({ path: "guard", why: "turn cap reached" });
    return { chat, shownIds, llmCostRs: 0 };
  }
  if (!ctx.signedIn && ev.kind === "text" && ev.deviceCapped) {
    say({ text: `That's today's limit of ${ctx.settings.guestDailyCap ?? 15} typed messages for guests on this device. Sign in to keep chatting — the pills and cards above still work.`, pills: [{ label: "Sign in", act: { t: "login" } }, { label: "Start over", act: { t: "reset" } }] });
    notes.push("Guard: guest daily limit per device reached. No parsing, no model call.");
    finish({ path: "guard", why: "guest daily device cap reached" });
    return { chat, shownIds, llmCostRs: 0 };
  }
  chat.typed++;
  if (picks.length) {
    // Taps go in first as coded slots; anything the text says is merged after, so the words win a conflict.
    chat.slots = applyAct(ctx.childProfiles, chat.slots, { t: "multi", acts: picks });
    chat.pillTaps += picks.length;
    notes.push(`${picks.length} selected pill${picks.length === 1 ? "" : "s"} applied as coded slots before parsing the text (the text wins any conflict).`);
  }

  const rules = rulesParse(text);
  const dec = needsLlm(rules, text);
  let parse: Parse = rules;
  let path: TurnInfo["path"] = "text-rules";
  let why = dec.why;
  let llm: TurnInfo["llm"];
  if (dec.llm) {
    if (ctx.settings.llmDisabled) {
      notes.push("Model calls are switched off (daily spend cap reached). Falling back to rules only.");
      why = `${dec.why}; model disabled, using rules result`;
    } else if (ctx.settings.parserModel === "real") {
      const m = ev.kind === "text" ? ev.model : undefined;
      if (!m || "failed" in m) {
        const reason = m ? m.failed : "no answer";
        notes.push(`Real model failed (${reason}). Using the rules result; nothing was charged.`);
        why = `${dec.why}; real model failed (${reason}), using rules result`;
      } else {
        const v = validateModelSlots(m.raw);
        const merged = mergeModelBelowRules(rules, v);
        parse = merged.parse;
        path = "text-llm";
        const costRs = llmCost(m.tokensIn, m.tokensOut);
        const mnotes = [merged.filled.length ? `filled ${merged.filled.join(", ")} (rules kept first say)` : "added nothing the rules had not found"];
        if (v.dropped.length) mnotes.push(`dropped values outside the fixed lists: ${v.dropped.join(", ")}`);
        if (merged.parse.conflicts && !rules.conflicts) mnotes.push("model saw several ages: asking which child");
        llm = { mode: "real", tin: m.tokensIn, tout: m.tokensOut, costRs, notes: mnotes };
        llmCostRs = costRs;
        chat.llmCalls++;
      }
    } else {
      const r = llmParse(text, chat.slots);
      parse = r.parse;
      path = "text-llm";
      llm = { mode: "simulated", tin: r.tokensIn, tout: r.tokensOut, costRs: r.costRs, notes: r.notes };
      llmCostRs = r.costRs;
      chat.llmCalls++;
    }
  }
  if (path === "text-rules") chat.ruleTurns++;
  const via = { path, why, input: text, picked: picks.length ? picks.map(actLabel) : undefined, intent: parse.intent, parsed: parse.slots, llm, parse: { confidence: parse.confidence, excluded: parse.excluded, conflicts: parse.conflicts, corrections: parse.corrections, fixes: parse.fixes } } as Omit<TurnInfo, "before" | "after" | "costRs" | "notes">;
  const cost = llm?.costRs ?? 0;

  if (parse.intent === "out_of_range") {
    say({ text: `I only curate for children up to 14, so I can't suggest anything for ${parse.outOfRange} years. If you're buying for a younger sibling or relative, tell me their age.`, pills: agePills() });
    finish({ ...via, costRs: cost });
    return { chat, shownIds, llmCostRs };
  }
  if (parse.intent === "advice") {
    const rel = relatedSearch(text);
    const age = parse.slots.age ?? chat.slots.age;
    if (rel) {
      const label = `${rel.label}${age ? ` for ${bandLabel(age).replace(" years", "")}` : ""}`;
      const acts: Act[] = [...(age && !chat.slots.age ? [{ t: "age", band: age } as Act] : []), { t: "cat", cat: rel.cat }];
      notes.push(`Advice topic mapped to a related search (${CATEGORIES[rel.cat]}). No advice given.`);
      say({ text: "That's a good question, but I only help find products, so a paediatrician or a trusted parenting site will serve you better. I can show something related instead:", pills: [{ label, act: acts.length === 1 ? acts[0] : { t: "multi", acts } }] });
    } else
      say({ text: "That's a good question, but I only help find products, so a paediatrician or a trusted parenting site will serve you better. If you'd like, I can look for something to play with instead. How old is the child?", pills: chat.slots.age ? [{ label: "Show ideas again", act: { t: "relax", what: "category" } }] : agePills() });
    finish({ ...via, costRs: cost });
    return { chat, shownIds, llmCostRs };
  }
  if (picks.length && (parse.intent === "greeting" || parse.intent === "other")) {
    // The words added nothing, but the picked pills did: search on those.
    notes.push(`Text intent '${parse.intent}' ignored because pills were picked alongside it.`);
    respond(via, cost);
    return { chat, shownIds, llmCostRs, history };
  }
  if (parse.intent === "greeting") {
    say({ text: "Hello! How old is the child you're shopping for?", pills: agePills() });
    finish({ ...via, costRs: cost });
    return { chat, shownIds, llmCostRs };
  }
  if (parse.intent === "other") {
    say({ text: "I can help with toys, books and gifts for children aged 0–14. Tell me the child's age, and anything else you know: a budget, an interest, or whether it's a gift.", pills: [...agePills(), ...TRY.slice(0, 2)] });
    finish({ ...via, costRs: cost });
    return { chat, shownIds, llmCostRs };
  }

  const ex = applyExclusions(mergeSlots(chat.slots, parse.slots, parse.clear, parse.reset), parse.excluded, notes);
  const merged = ex.slots;
  if (parse.conflicts?.ages?.length) {
    // Two different ages in one message: ask which child rather than guess. Nothing is searched yet.
    chat.slots = merged;
    const bands = parse.conflicts.ages;
    say({
      text: `${ex.lead}Which child is this for? You mentioned ages ${listText(bands.map((b) => bandLabel(b).replace(" years", "")))}. Pick one and I'll search for that age.`,
      pills: [...bands.map((b) => ({ label: bandLabel(b).replace(" years", ""), act: { t: "age", band: b } as Act })), ...profilePills({ children: ctx.childProfiles })],
    });
    notes.push(`Ages ${bands.join(" and ")} in one message: asked which child instead of guessing. Other details were kept.`);
    finish({ ...via, costRs: cost });
    return { chat, shownIds, llmCostRs };
  }
  if (parse.intent === "cert") {
    chat.slots = merged;
    const token = parse.cert!;
    const { matches } = certSearchCatalogue(snap, merged, token);
    const info: Record<string, CardInfo> = {};
    matches.slice(0, 6).forEach((m) => (info[m.product.id] = { note: m.evidence, tag: "evidence" }));
    if (matches.length) {
      say({
        text: `I only mention a certification when we hold a current evidence record for it. ${matches.length} product${matches.length === 1 ? "" : "s"} ${merged.age ? `for ${bandLabel(merged.age).replace(" years", "")} ` : ""}have one on file for "${token.toUpperCase()}". The record is shown under each card:`,
        cards: matches.slice(0, 6).map((m) => m.product.id),
        cardInfo: info,
        pills: merged.age ? [{ label: "Start over", act: { t: "reset" } }] : agePills(),
      });
      matches.slice(0, 6).forEach((m) => chat.shown.push(m.product.id));
    } else {
      say({
        text: `We don't hold a current evidence record for "${token.toUpperCase()}" on any matching product, so I can't say that any of them has it. I can show ideas without making that claim.`,
        pills: merged.age ? [{ label: "Show ideas without the claim", act: { t: "relax", what: "category" } }] : agePills(),
      });
    }
    notes.push("Certification questions are answered only from evidence_current. No record, no claim.");
    finish({ ...via, costRs: cost, result: undefined });
    return { chat, shownIds, llmCostRs };
  }

  chat.slots = merged;
  if (parse.corrections.length) notes.push(`Correction: ${parse.corrections.join(", ")} replaced the earlier value.`);
  const echo = confidenceEcho(parse, merged, notes);
  respond(via, cost, ex.lead + echo.text, echo.pills);
  return { chat, shownIds, llmCostRs, history };
}
