# Synthetic catalogue and ranking harness: decisions log

This file records each decision taken while building the synthetic catalogue and the ranking evaluation
harness, and the reason for it. Each phase adds its own section when it is approved and built.

Owner sign-off on 2026-11-27: "Go ahead with your recommendations." Points D1 to D4 below were the open
questions; the recommended option was taken for each.

## Decisions the owner was asked about

### D1. Re-baseline the repo's `AGENTS.md` (accepted)
- **What:** ran `agents-md-sync.sh accept`. This rewrote `.agents-md.sha256` and left `AGENTS.md` unchanged.
- **Why:** the only edit since the rules were written was the Next.js block that `next dev` appends on its own.
  Without the re-baseline, every session would flag the file as hand-edited and ask about it again.

### D2. Carry v5 saved data forward instead of wiping it (accepted)
- **What:** `DATA_VERSION` 5 → 6 and `KEY` `wfk-demo-v5` → `wfk-demo-v6`, as the repo rule requires. `load()` in
  `lib/store.tsx` reads the old `wfk-demo-v5` entry once, then keeps:
  - account, saved items, history, child profiles and consents;
  - deletion requests, click events, sales and chat counts;
  - Ops settings.

  It rebuilds the catalogue with the synthetic products on, saves the result under the new key, and removes
  the old key.
- **Why:**
  - The v5 → v6 change only adds a catalogue. Nothing in the person's own data changed shape, so wiping it
    would throw data away for no reason.
  - The repo's usual approach (bump the key, everyone reseeds) is still the fallback for future breaking
    changes.
- **Trade-off:** edits a tester made to the catalogue in v5 (stage moves, evidence, approvals) are not
  carried over. That is the same as before for any version bump.

### D3. What the Ops "synthetic catalogue" switch keeps (accepted)
- **What:** `reseedCatalogue(old, now, synthetic)` in `lib/seed.ts` rebuilds these from the seed:
  - brands, products, evidence, profiles, reason lines and routes;
  - the status log, diffs and scrape runs;
  - impressions.

  It keeps the same personal data as D2. Saved items that point at products no longer in the catalogue
  (for example `syn-` ids when switching off) are dropped. It also bumps `catalogueVersion` and clears the
  ranking cache. The checkbox asks for confirmation and says plainly what is lost.
- **Why:**
  - Merging two catalogues while keeping someone's edits to individual products would need per-row change
    tracking. That is far more than a small demo switch needs.
  - Impressions are reset because they count catalogue ids. Keeping them would mix two different catalogues
    in the exposure figures.
- **Reuse:** the same function powers D2, so there is one code path and it can be tested on its own.

### D4. Products with no brand point at a brand id that does not exist (accepted)
- **What:** two products use `brandId: "b-syn-missing"`. A new `brandOf(d, id)` helper in `lib/types.ts` returns a
  placeholder brand named "(no brand on file)" when the id is unknown. Four pages were changed from
  `d.brands.find(...)!` to `brandOf(...)`: the product page, the admin product page, the click-out page and
  the chat card. Two more uses in the pipeline page now go through `brandOf` too.
- **Why:**
  - `Product.brandId` is a required string, so "no brand" can't be expressed by leaving the field empty
    without a type change.
  - An unknown id is exactly what a bad import would produce, so it tests the realistic failure.
  - The gate already treats a missing brand as a failed "Name and brand set" check.
  - Without the helper, those pages would crash on such a product.

## Decisions taken within the approved plan

### D5. Layout is written down; the PRNG only fills in details
- **What:** the dense cells, the thin cells and the brand counts are fixed tables in `lib/synthetic.ts`
  (`DENSE`, `THIN`, brand quotas). The seeded PRNG (mulberry32, `SYNTHETIC_SEED = 20261127`) picks names,
  prices within a tier, interests, age sub-ranges, giftable, boost, and which plain products become the
  deliberate cases.
- **Why:** a purely random layout can't guarantee "at least 8 thin cells" or "one brand with exactly 1
  product". Fixed tables make those targets hold by construction. The PRNG still gives a varied catalogue
  that is identical on every run.

### D6. Thin cells stay thin in the depth grid
- **What:** a product only stretches its age range into the next band, or uses the wide 18 to 96 month range,
  when none of the cells it would reach is a thin cell.
- **Why:** the catalogue-depth grid in Admin > Ops counts a product in every band its age range overlaps.
  Without this rule, overlapping products would quietly fill the thin cells and the grid would flag nothing.
- **Choice of thin cells:** they were picked where the hand-made catalogue is also empty, so the live grid
  matches the plan:
  - 13+: soft, sensory, building, pretend and books;
  - 0-2: STEM and art;
  - 9-12: soft and sensory;
  - 6-8: soft.

### D7. Brand skew
- **What:**
  - Alder Test Toys has about 40 products, 7 of them in 3-5 building, so the diversity cap of 2 per brand
    has something to bite on.
  - Birch, Cedar, Delta and Elm have 22, 20, 18 and 16.
  - Fern Test Play has exactly 1.
  - The rest go round-robin across Gale, Hazel and the five authorised hand-made brands, at 11 to 13 each.
  - The 8 new brands are all authorised. Elm, Fern and Hazel are "No deal signed yet" with route `none`;
    the others are affiliate or referral.
- **Why:**
  - It matches the brief.
  - **Banyan Books gets no synthetic products.** Its authorisation is expired, but `visibility()` doesn't
    check authorisation, so its products would appear to parents (see finding F1).
  - Brand names contain "Test" and use `.example` URLs, so they can't be mistaken for real brands.

### D8. No-photo and no-brand products sit in Commercial onboarding, not Published
- **What:** the 2 no-photo and 2 no-brand products are pre-publish (Commercial onboarding). There, the
  pipeline shows them as "Gate 7/10" with the photo or brand check failing.
- **Why:** the publish gate runs only when moving a product to Published. `visibility()` (what parents see)
  doesn't re-check the photo or brand. A published product with no photo would be live, which is the
  opposite of what the brief wants to show. See F1.

### D9. Synthetic products are checked at most 4 days before the base date
- **What:** `lastCheckedAt` is 1 to 4 days ago, except the 3 deliberately stale products (21 days ago).
- **Why:** staleness means "more than 30 days since last checked". With a 1 to 10 day spread, about two
  thirds of the catalogue went stale at +26 days, and the "expiring at +26" products were hidden a day
  early. With at most 4 days, only the deliberate cases drop out:
  - offset 0: 153 synthetic products visible;
  - +10 days: 150 (the 3 stale ones gone);
  - +26 days: 147 (the 3 expiring ones gone too).

  This matches the hand-made seed, which uses 4 days by default.

### D10. Existing smoke tests use the hand-made catalogue only
- **What:** every `makeSeed(new Date())` in `scripts/smoke.ts` became `makeSeed(new Date(), { synthetic: false })`.
  `makeSeed` defaults to synthetic on, as the demo requires.
- **Why:** those tests assert things about specific hand-made products. For example, "music toys for a 4 year
  old under ₹500" must find nothing under ₹500 and step up. 200 extra products would change those answers
  without anything being wrong. Tests of the synthetic catalogue itself come in Phase 4.

### D11. Boundary prices live in fixed cells
- **What:** these cells carry exact prices:
  - 3-5 pretend: 499, 500, 501, 999, 1000, 1001;
  - 6-8 STEM: 1999, 2000, 2001, 4999, 5000, 5001;
  - 0-2 sensory: 499, 501, 1000, 1001.

  Those products are always published and never used for the deliberate cases.
- **Why:** the evaluation harness (Phase 3) needs to query a boundary product by age + category and know it
  is visible. Keeping these products plain stops a case like "stale" from hiding one by accident.

### D12. Claims without evidence: 2 safety, 2 developmental
- **What:**
  - 2 products say "Non-toxic finish throughout." and have no safety_cert evidence row.
  - 2 say "Develops fine motor control." The demo never holds developmental evidence.
- **Why:** this covers both restricted-claim patterns in the lint (`SAFETY_RE` and `DEV_RE`). All 4 are hidden
  from parents, and their public page returns "This product isn't available".

### D13. The import cycle between `lib/seed.ts` and `lib/synthetic.ts` is kept
- **What:** `makeSeed` imports `makeSyntheticProducts`, and `lib/synthetic.ts` imports the seed helpers
  (`profileFor`, `reasonsFor`, `disclosureFor`, `isoDay`, `addDays`, `makeBrands`, `routeKindFor`, `hostFor`).
- **Why:** the brief asks for both: reuse the seed helpers, and have `makeSeed` append the synthetic products.
  The cycle is safe because neither module uses the other's exports at load time. A comment in `seed.ts`
  says so. It runs under tsx, `next build` and in the browser.

### D14. Admin pipeline with 200+ rows
- **What:**
  - a text filter (name, id, brand or category);
  - a "Hide synthetic" checkbox;
  - at most 40 tiles per column, with a "Show all N" button;
  - a "Synthetic" badge on each synthetic tile.

  The depth grid, CSV export and saved/history lists needed no change: they are fixed size or already
  safe when a product is missing.
- **Why:** this is the smallest change that keeps the board usable. The Published column holds about 180
  tiles with the synthetic catalogue on. No redesign.

## Phase 2: ranking weights in one config

Owner sign-off on 2026-11-27: "Commit this phase and move to the next phase."

### D15. Which numbers went into `RANK_WEIGHTS`
- **What:** these nine moved into a frozen `RANK_WEIGHTS` object in `lib/rank.ts`, with a `RankWeights` type:

  | Weight | Value |
  |---|---|
  | category | 40 |
  | interest | 15 |
  | ageFitMax | 20 |
  | ageFitDivisor | 6 |
  | priceFit | 10 |
  | gift | 8 |
  | alreadyShown | -30 |
  | maxPerBrand | 2 |
  | maxPerCategory | 2 |

  These stay as they were:
  - **Curator boost:** still the product's raw 0-10 value.
  - **Top-20 candidate cut:** stays a constant.
  - **Cache size (200):** stays a constant.
  - **Result limits:** still `ops.limitSpecific` and `ops.limitVague`.
- **Why:**
  - The nine are the numbers the brief listed.
  - Curator boost is a per-product value a curator sets, not a ranking weight.
  - The top-20 cut is a pool size: it only matters when diversity skips more than 17 candidates.
  - Result limits already have their own Ops setting.
  - Turning the boost or the pool size into weights would be a behaviour lever the brief didn't ask for.
    They can be added later if `--compare` shows a need.

### D16. Cache key changes only for a different weight set
- **What:** the key gets `:w<fingerprint>` (the nine values joined) only when the fingerprint differs from the
  defaults. An override object holding the default values shares the default key.
- **Why:**
  - Default keys stay byte-identical, so shared cache entries and the Inspector's key display don't change.
  - Comparing by value rather than by object reference means an identical copy can't split the cache.

### D17. How "identical behaviour" was proven
- **What:**
  - **One-off check.** Before the edit, I saved the full output of `search()` for 5,280 query pairs, then
    ran the same thing after the edit. The two files are byte-identical. Each pair is one query run fresh,
    then again with its results marked as already shown. The output covers result ids, scores, score parts,
    the sponsored flag, the reason line, the relax options, the total and the cache key. The queries cover
    every age × category × budget combination, each with no extra slot, two interests, gift or
    personalisable, on both catalogues, at offsets 0 and +26.
  - **Permanent smoke tests:**
    - scores equal the old formula, rewritten with its literal numbers inside the test;
    - the already-shown penalty is still -30;
    - an identical override gives the same key and results;
    - a different override gets its own key and is actually used;
    - the override doesn't leak into the default cache entry.
- **Why:** the snapshot proves nothing changed today. The smoke tests stop a future edit from changing the
  defaults by accident.

## Findings (not fixed; for the owner to decide)

- **F1. `visibility()` checks less than the publish gate.** A published product stays visible to parents
  when any of these happens later:
  - its photo is removed;
  - its brand is not on file;
  - its brand's authorisation expires.

  Banyan Books today: authorisation expired 35 days ago, yet "Picture book box set" and "Illustrated space
  atlas" are live. The scraper refuses to refresh them, so they will eventually go stale (30 days), but
  until then they show. Decide whether visibility should also require a current brand authorisation (and a
  photo and brand).
- **F2. The docs disagree on when the dino puzzle goes stale.** `docs/docs/04-ranking-and-gate.md` says +10
  days; the Ops page note says +7. It is checked 24 days ago, so it goes stale at +7.
- **F3. `config/CLARIFY-CONFIRM-DETAIL.md` and `scripts/session-start.sh` are missing** from dev-agent-skills,
  although `AGENTS.md` points at both. The checks were run by hand this session.
