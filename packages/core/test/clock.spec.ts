import { describe, expect, it } from "vitest";
import { compareIds, dayOf, fixedClock, offsetClock, PRODUCTION_TIME_ZONE } from "../src/clock";

describe("dayOf", () => {
  it("gives the UTC day by default", () => {
    expect(dayOf(new Date("2026-12-01T23:59:59Z"))).toBe("2026-12-01");
  });
  it("rolls over to the next IST day at 18:30 UTC, not before", () => {
    expect(dayOf(new Date("2026-12-01T18:29:59Z"), PRODUCTION_TIME_ZONE)).toBe("2026-12-01");
    expect(dayOf(new Date("2026-12-01T18:30:00Z"), PRODUCTION_TIME_ZONE)).toBe("2026-12-02");
  });
  it("agrees between UTC and IST at noon IST (the parity test's base instant)", () => {
    const t0 = new Date("2026-12-01T06:30:00Z");
    expect(dayOf(t0, "UTC")).toBe(dayOf(t0, PRODUCTION_TIME_ZONE));
  });
});

describe("clocks", () => {
  it("fixedClock never moves and offsetClock adds whole days", () => {
    const c = fixedClock("2026-12-01T06:30:00Z");
    expect(c.now().toISOString()).toBe("2026-12-01T06:30:00.000Z");
    expect(offsetClock(c, 26).now().toISOString()).toBe("2026-12-27T06:30:00.000Z");
  });
  it("fixedClock returns a fresh Date each time, so callers cannot move it", () => {
    const c = fixedClock("2026-12-01T06:30:00Z");
    c.now().setFullYear(2000);
    expect(c.now().getUTCFullYear()).toBe(2026);
  });
});

describe("compareIds", () => {
  it("is ordinal: hyphen before digits before letters, and matches uuid string order", () => {
    expect(["syn-010", "p-kite", "syn-002", "b-oak"].sort(compareIds)).toEqual(["b-oak", "p-kite", "syn-002", "syn-010"]);
    // Fixed-width lowercase hex: ordinal order is numeric order (0x0a < 0x10).
    expect(compareIds("00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-000000000010")).toBe(-1);
    expect(compareIds("a", "a")).toBe(0);
  });
});
