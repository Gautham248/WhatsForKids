// What time is it? Every rule that depends on the date (evidence expiry, authorisation expiry, staleness, the
// sponsored window, the cache key) reads it through a Clock, so tests can fix it and the demo can move it forward.

export type Clock = { now: () => Date };

export const DAY_MS = 86_400_000;

/** The deployment's calendar day. The demo keeps UTC (its seed dates are UTC days); production uses IST. */
export const DEMO_TIME_ZONE = "UTC";
export const PRODUCTION_TIME_ZONE = "Asia/Kolkata";

export const systemClock: Clock = { now: () => new Date() };

export const fixedClock = (iso: string | Date): Clock => {
  const at = new Date(iso);
  return { now: () => new Date(at.getTime()) };
};

export const offsetClock = (base: Clock, days: number): Clock => ({
  now: () => new Date(base.now().getTime() + days * DAY_MS),
});

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** Calendar day (YYYY-MM-DD) of an instant in a time zone. */
export const dayOf = (instant: Date, timeZone: string = DEMO_TIME_ZONE): string => {
  if (timeZone === "UTC") return instant.toISOString().slice(0, 10);
  let f = dayFormatters.get(timeZone);
  if (!f) {
    // en-CA formats as YYYY-MM-DD.
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(timeZone, f);
  }
  return f.format(instant);
};

/** Ordinal string compare. Used for every tie-break so that string ids and order-preserving uuids sort alike. */
export const compareIds = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
