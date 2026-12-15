// The keyword lists that make a product's copy assert a restricted claim ("no record, no line").
// Single source: lib gate (TypeScript, demo) builds its regexes from these strings, and the production SQL function
// asserted_claims() must contain the same patterns translated by toPostgresPattern (a schema test checks that).

/** Safety certification words: isi, bis, certified, non-toxic, BPA-free, safety-tested, lead-free, child-safe. */
export const SAFETY_PATTERN =
  "\\b(isi|bis|certified|certification|non-?toxic|bpa[- ]?free|safety[- ]tested|lead[- ]free|child[- ]safe)\\b";

/** Developmental claims: develops, improves, boosts, enhances, builds fine/gross, helps your child learn/develop. */
export const DEVELOPMENTAL_PATTERN =
  "\\b(develops?|improves?|boosts?|enhances?|builds? (fine|gross)|helps (your )?(child|kids?) (to )?(learn|develop))\\b";

export const SAFETY_RE = new RegExp(SAFETY_PATTERN, "i");
export const DEVELOPMENTAL_RE = new RegExp(DEVELOPMENTAL_PATTERN, "i");

/** Postgres ARE syntax for the same pattern: \b (word boundary) is \y in Postgres. Use with the ~* operator. */
export const toPostgresPattern = (jsPattern: string): string => jsPattern.replaceAll("\\b", "\\y");
