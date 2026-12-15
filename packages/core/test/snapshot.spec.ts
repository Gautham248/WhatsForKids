import { describe, expect, it } from "vitest";
import { fixedClock, offsetClock } from "../src/clock";
import { makeSeed } from "../src/demo-data/seed";
import { evidenceCurrent, visibility } from "../src/gate";
import { clearRankCache, search, searchCatalogue } from "../src/rank";
import { snapshotFromData } from "../src/snapshot";

const T0 = "2026-12-01T06:30:00Z";
const base = fixedClock(T0);
const data = makeSeed(base.now(), { synthetic: true });

describe.each([0, 10, 26])("snapshotFromData at +%i days", (offset) => {
  const clock = offsetClock(base, offset);
  const snap = snapshotFromData(data, clock);

  it("holds exactly the products visibility() allows", () => {
    const expected = data.products.filter((p) => visibility(data, p, clock).visible).map((p) => p.id);
    expect(snap.products.map((p) => p.id)).toEqual(expected);
    expect(snap.products.length).toBeGreaterThan(100);
  });
  it("holds only approved reason lines, only for visible products", () => {
    for (const [productId, lines] of snap.reasons) {
      expect(snap.byId.has(productId)).toBe(true);
      expect(lines.every((l) => l.approved && l.productId === productId)).toBe(true);
    }
  });
  it("holds exactly the current evidence of each visible product", () => {
    for (const p of snap.products) {
      const expected = evidenceCurrent(data, p.id, clock).map((e) => e.id);
      expect((snap.evidence.get(p.id) ?? []).map((e) => e.id)).toEqual(expected);
    }
  });
});

describe("explicit clock", () => {
  it("matches the demo's own offset clock", () => {
    const d = structuredClone(data);
    d.ops.clockOffsetDays = 26;
    const viaOps = snapshotFromData(d);
    const viaClock = snapshotFromData(data, offsetClock({ now: () => new Date() }, 26));
    expect(viaOps.products.map((p) => p.id)).toEqual(viaClock.products.map((p) => p.id));
  });
  it("hides a product the moment its photo is removed (no version bump needed)", () => {
    const d = structuredClone(data);
    const victim = snapshotFromData(d, base).products[0];
    const p = d.products.find((x) => x.id === victim.id);
    if (!p) throw new Error("seed changed");
    p.photo = "";
    expect(snapshotFromData(d, base).byId.has(victim.id)).toBe(false);
  });
});

describe("search over Data and over a snapshot", () => {
  it("returns the same result for the same instant", () => {
    const d = structuredClone(data);
    const slots = { age: "3-5" as const, interests: ["dinosaurs"] };
    clearRankCache();
    const viaData = search(d, slots);
    clearRankCache();
    const viaSnap = searchCatalogue(snapshotFromData(d), slots, [], d.ops);
    expect(viaSnap.ranked.map((r) => r.id)).toEqual(viaData.ranked.map((r) => r.id));
    expect(viaSnap.ranked.length).toBeGreaterThan(0);
  });
});
