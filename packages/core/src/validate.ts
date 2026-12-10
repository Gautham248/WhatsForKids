// Strict validators for coded values arriving from outside (the backend's request bodies, CSV rows). They accept
// only vocabulary values and the exact shapes in types.ts and chat.ts; anything else is refused, never repaired.
// Hard constraint 1: a slot can never carry free text.

import type { Act } from "./chat";
import { BANDS, BUDGETS, CATEGORIES, INTERESTS, type Slots } from "./types";

export type Checked<T> = { ok: true; value: T } | { ok: false };

const OCCASIONS = ["birthday", "festival", "return_gift"] as const;
const RECIPIENTS = ["own", "gift"] as const;
const GENDERS = ["boy", "girl"] as const;
const RELAX = ["budget", "category", "personalisable"] as const;
const MAX_INTERESTS = 2;
const MAX_MULTI = 12;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = <T extends string | number>(list: readonly T[], v: unknown): v is T => list.some((x) => x === v);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));
const fail = { ok: false } as const;

const SLOT_KEYS = ["age", "category", "budget", "interests", "recipient", "occasion", "gender", "personalisable"] as const;

/** Slots with vocabulary values only. Unknown keys, unknown values, or more than 2 interests are refused. */
export const validateSlots = (input: unknown): Checked<Slots> => {
  if (!isRecord(input) || !onlyKeys(input, SLOT_KEYS)) return fail;
  const s: Slots = {};
  const { age, category, budget, interests, recipient, occasion, gender, personalisable } = input;
  if (age !== undefined) {
    if (!oneOf(BANDS, age)) return fail;
    s.age = age;
  }
  if (category !== undefined) {
    if (typeof category !== "string" || !Object.hasOwn(CATEGORIES, category)) return fail;
    s.category = category;
  }
  if (budget !== undefined) {
    if (!oneOf(BUDGETS, budget)) return fail;
    s.budget = budget;
  }
  if (interests !== undefined) {
    if (!Array.isArray(interests) || interests.length > MAX_INTERESTS) return fail;
    if (!interests.every((i) => typeof i === "string" && Object.hasOwn(INTERESTS, i))) return fail;
    if (new Set(interests).size !== interests.length) return fail;
    if (interests.length) s.interests = [...(interests as string[])];
  }
  if (recipient !== undefined) {
    if (!oneOf(RECIPIENTS, recipient)) return fail;
    s.recipient = recipient;
  }
  if (occasion !== undefined) {
    if (!oneOf(OCCASIONS, occasion)) return fail;
    s.occasion = occasion;
  }
  if (gender !== undefined) {
    if (!oneOf(GENDERS, gender)) return fail;
    s.gender = gender;
  }
  if (personalisable !== undefined) {
    if (typeof personalisable !== "boolean") return fail;
    if (personalisable) s.personalisable = true;
  }
  return { ok: true, value: s };
};

/**
 * A pill act. `text` acts are never accepted (text arrives only as a text event). `multi` holds at most 12 acts and
 * cannot nest. `profile` is refused here; the caller allows it only when child profiles are on (M3).
 */
export const validateAct = (input: unknown, nested = false): Checked<Act> => {
  if (!isRecord(input) || typeof input.t !== "string") return fail;
  const a = input;
  const shape = (keys: readonly string[]) => onlyKeys(a, ["t", ...keys]);
  switch (a.t) {
    case "age":
      return shape(["band"]) && oneOf(BANDS, a.band) ? { ok: true, value: { t: "age", band: a.band } } : fail;
    case "cat":
      return shape(["cat"]) && typeof a.cat === "string" && Object.hasOwn(CATEGORIES, a.cat) ? { ok: true, value: { t: "cat", cat: a.cat } } : fail;
    case "budget":
      return shape(["cap"]) && oneOf(BUDGETS, a.cap) ? { ok: true, value: { t: "budget", cap: a.cap } } : fail;
    case "interest":
      return shape(["i"]) && typeof a.i === "string" && Object.hasOwn(INTERESTS, a.i) ? { ok: true, value: { t: "interest", i: a.i } } : fail;
    case "recipient":
      return shape(["r"]) && oneOf(RECIPIENTS, a.r) ? { ok: true, value: { t: "recipient", r: a.r } } : fail;
    case "gender":
      return shape(["g"]) && oneOf(GENDERS, a.g) ? { ok: true, value: { t: "gender", g: a.g } } : fail;
    case "occasion":
      return shape(["o"]) && oneOf(OCCASIONS, a.o) ? { ok: true, value: { t: "occasion", o: a.o } } : fail;
    case "relax":
      return shape(["what"]) && oneOf(RELAX, a.what) ? { ok: true, value: { t: "relax", what: a.what } } : fail;
    case "personal":
    case "reset":
    case "login":
      return shape([]) ? { ok: true, value: { t: a.t } } : fail;
    case "load": {
      if (!shape(["slots"])) return fail;
      const slots = validateSlots(a.slots);
      return slots.ok ? { ok: true, value: { t: "load", slots: slots.value } } : fail;
    }
    case "multi": {
      if (nested || !shape(["acts"]) || !Array.isArray(a.acts) || a.acts.length > MAX_MULTI) return fail;
      const acts: Act[] = [];
      for (const x of a.acts) {
        const checked = validateAct(x, true);
        if (!checked.ok) return fail;
        acts.push(checked.value);
      }
      return { ok: true, value: { t: "multi", acts } };
    }
    default:
      return fail;
  }
};
