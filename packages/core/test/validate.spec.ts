// validate.ts: only vocabulary values and exact shapes get through (hard constraint 1).

import { describe, expect, it } from "vitest";
import { validateAct, validateSlots } from "../src/validate";

const CANARY = "ZQX-canary-7731 my daughter Aisha";

describe("validateSlots", () => {
  it("accepts every slot with vocabulary values", () => {
    const s = { age: "3-5", category: "building", budget: 1000, interests: ["dinosaurs", "space"], recipient: "gift", occasion: "birthday", gender: "girl", personalisable: true };
    expect(validateSlots(s)).toEqual({ ok: true, value: s });
    expect(validateSlots({})).toEqual({ ok: true, value: {} });
  });

  it.each([
    ["a non-object", "3-5"],
    ["an array", []],
    ["an unknown key", { name: "Aisha" }],
    ["free text in category", { category: CANARY }],
    ["an unknown band", { age: "4" }],
    ["a budget that is not a cap", { budget: 1500 }],
    ["a budget as a string", { budget: "1000" }],
    ["three interests", { interests: ["dinosaurs", "space", "art"] }],
    ["an unknown interest", { interests: [CANARY] }],
    ["a repeated interest", { interests: ["space", "space"] }],
    ["an unknown occasion", { occasion: "wedding" }],
    ["personalisable as a string", { personalisable: "yes" }],
    ["a prototype key", JSON.parse('{"__proto__": {"age": "3-5"}}')],
    ["an inherited category name", { category: "toString" }],
  ])("refuses %s", (_label, input) => {
    expect(validateSlots(input)).toEqual({ ok: false });
  });
});

describe("validateAct", () => {
  it.each([
    [{ t: "age", band: "6-8" }],
    [{ t: "budget", cap: 500 }],
    [{ t: "relax", what: "category" }],
    [{ t: "reset" }],
    [{ t: "load", slots: { age: "0-2" } }],
    [{ t: "multi", acts: [{ t: "age", band: "3-5" }, { t: "interest", i: "space" }] }],
  ])("accepts %j", (act) => {
    expect(validateAct(act)).toEqual({ ok: true, value: act });
  });

  it.each([
    ["a text act", { t: "text", text: CANARY }],
    ["a profile act", { t: "profile", id: "x" }],
    ["an extra field", { t: "reset", note: CANARY }],
    ["a nested multi", { t: "multi", acts: [{ t: "multi", acts: [] }] }],
    ["a multi with 13 acts", { t: "multi", acts: Array.from({ length: 13 }, () => ({ t: "reset" })) }],
    ["load with free text", { t: "load", slots: { category: CANARY } }],
    ["an unknown kind", { t: "delete" }],
  ])("refuses %s", (_label, act) => {
    expect(validateAct(act)).toEqual({ ok: false });
  });
});
