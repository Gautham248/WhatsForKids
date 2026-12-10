// A larger synthetic catalogue for the EXPLAIN and timing check (plan 4.6, task T09): the demo seed plus copies of
// the synthetic generator's output with new ids. Same rules, same proportions of deliberate cases. Dummy data.

import { makeSyntheticProducts } from '@wfk/core/demo-data/synthetic';
import type { Data } from '@wfk/core/types';

const SYNTHETIC_ID = /\bsyn-(\d+)\b/g;

/** Renames every synthetic product id (syn-001 -> syn-c2-001) wherever it appears, URLs and derived ids included. */
const renamed = <T>(value: T, copy: number): T =>
  JSON.parse(JSON.stringify(value).replace(SYNTHETIC_ID, `syn-c${copy}-$1`)) as T;

/** `base` plus copies of the synthetic catalogue until it holds at least `count` products. Does not modify `base`. */
export const scaleSynthetic = (base: Data, count: number, now: Date): Data => {
  const out: Data = structuredClone(base);
  for (let copy = 2; out.products.length < count; copy++) {
    const syn = renamed(makeSyntheticProducts(now), copy);
    out.products.push(...syn.products);
    out.evidence.push(...syn.evidence);
    Object.assign(out.profiles, syn.profiles);
    out.reasons.push(...syn.reasons);
    Object.assign(out.routes, syn.routes);
    out.statusLog.push(...syn.statusLog);
  }
  return out;
};
