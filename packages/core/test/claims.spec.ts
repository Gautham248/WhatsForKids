import { describe, expect, it } from "vitest";
import { DEVELOPMENTAL_PATTERN, DEVELOPMENTAL_RE, SAFETY_PATTERN, SAFETY_RE, toPostgresPattern } from "../src/claims";

describe("claim patterns", () => {
  it.each(["ISI-marked", "BIS licence", "certified", "non-toxic", "nontoxic", "BPA free", "safety-tested", "lead free", "child-safe"])(
    "flags the safety word %s",
    (word) => expect(SAFETY_RE.test(`A wooden stacker, ${word}.`)).toBe(true),
  );
  it.each(["develops", "improves", "boosts", "enhances", "builds fine", "builds gross", "helps your child learn", "helps kids develop"])(
    "flags the developmental phrase %s",
    (phrase) => expect(DEVELOPMENTAL_RE.test(`This ${phrase} motor skills.`)).toBe(true),
  );
  it("does not flag look-alike words", () => {
    expect(SAFETY_RE.test("This visit was fun, a basis for play.")).toBe(false);
    expect(DEVELOPMENTAL_RE.test("A developer kit")).toBe(false);
  });
  it("translates word boundaries for Postgres and changes nothing else", () => {
    expect(toPostgresPattern(SAFETY_PATTERN)).toBe(SAFETY_PATTERN.replaceAll("\\b", "\\y"));
    expect(toPostgresPattern(DEVELOPMENTAL_PATTERN)).not.toContain("\\b");
    expect(toPostgresPattern(DEVELOPMENTAL_PATTERN).startsWith("\\y(") && toPostgresPattern(DEVELOPMENTAL_PATTERN).endsWith(")\\y")).toBe(true);
  });
});
