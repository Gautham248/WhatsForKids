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
    *(Since D28 `visibility()` does check it; the choice stands so Banyan stays a hand-made-only example.)*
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

## Phase 3: evaluation harness

Owner sign-off on 2026-11-27: "Commit this phase and move to the next phase." D18 below was asked about
separately, because a hard check could only pass by changing ranking.

### D18. The sponsored slot now respects the diversity caps (asked; the owner chose "respect caps")
- **What:** `search()` in `lib/rank.ts` now skips a sponsored product whose brand already has
  `maxPerBrand` results. When no category was asked for, it also skips one whose category already has
  `maxPerCategory`. If no sponsored product fits, no paid slot is used. Organic results are untouched.
- **Why:** the harness's "max 2 per brand" hard check failed for "something for an 11 year old" and
  "festival gift for a 9 year old" at every clock offset. Tinker already held 2 results, and its sponsored
  Gear builder set was inserted as a third. Paying was a way past the diversity rule.
- **Options offered:**
  - respect caps (chosen);
  - let the paid card displace the brand's lowest organic card (a bigger change, since payment then
    removes an organic result);
  - exempt sponsored cards from the caps (no code change; the rule would just say payment can get past
    the cap).
- **Effect, measured against the Phase 2 snapshot:** 160 of 10,560 result sets changed.
  - In 150, the cap-breaking paid slot is gone and the next organic result takes its place.
  - In 10, a different sponsored product fills the slot.
  - On fresh queries, the organic order never changed. 51 repeat queries differ only because the set of
    already-shown products differed.
- **Smoke test replaced:** "sponsored slot fills position 2" asserted the old behaviour, using Tinker's
  gear set for 9-12. It became two tests:
  - a sponsored product is skipped when its brand is at the cap;
  - the paid slot still fills position 2 when the brand is under the cap. The test picks a qualifying
    product outside the top 6 at run time.
- **Docs:** `docs/docs/04-ranking-and-gate.md` and `app/how-it-works/page.tsx` were updated. The How it works
  example moved from "a 9 year old" to "a 5 year old"; the 9-year-old search no longer shows the paid slot.

### D19. Which checks are hard and which are only reported
- **What:**
  - **Hard (exit 1):**
    - every result passes the filters;
    - no hidden, stale, missing-evidence or unpublished product;
    - no eligible product is dropped (search's `total` equals an independent recount);
    - brand and category caps;
    - result count within the limit;
    - sponsored: at most 1, labelled, current window, never an expired or non-qualifying one;
    - budget boundaries;
    - relax pills instead of a dead end;
    - the budget step-up;
    - each case parses as labelled;
    - the drop-out schedule.
  - **Reported:**
    - expected counts;
    - reason-tag priority;
    - top result has the highest interest overlap;
    - order changes on a repeated query;
    - a qualifying sponsored product is shown;
    - top-5 impression share;
    - zero-result share.
- **Why:** the brief listed filters, hidden products, diversity caps and boundary cases as hard, and
  top-5 share and zero-result share as provisional. The other hard checks are either rules the product
  already promises (limit, sponsored, no dead end, the budget step) or harness integrity (parsing, drop-out
  schedule). Expected counts depend on catalogue depth, so on dummy data they are information, not a rule.

### D20. The checks don't reuse the code they check
- **What:** `ranking-eval.ts` has its own filter check (age overlap from `BAND_MONTHS`, price, category,
  personalisation) and its own visibility check (status, staleness, route, every asserted claim has current
  evidence, plus the generator's list of deliberate cases). It recounts eligible products and compares that
  with `search().total`.
- **Why:** if the harness called `search()`'s own filters, a filter bug would pass its own test. The recount
  also catches a product being wrongly dropped, which looking only at the results can't.

### D21. Text cases run through the real chat path, with the model off
- **What:** text cases call `runTurn` on a fresh chat, with `ops.llmDisabled = true` (rules only). Slot cases
  call `search()` directly. Each text case has an `expectSlots`; if the rules read something else, a hard
  "case parses as labelled" check fails.
- **Why:**
  - The no-match budget step and the relax pills only exist in `runTurn`, so they can't be tested through
    `search()`.
  - Turning the model off keeps the run free and deterministic.
  - `expectSlots` stops a parser change from quietly turning a case into a different query.
- **Rewording:** "gift for my nephew who is 3" was reworded to "gift for my 3 year old nephew", because the
  rules drop the age in the first form. See finding F4.

### D22. Boundary cases isolate the price filter
- **What:** boundary cases run with room for 20 results and both diversity caps off (a weights override).
  They then check that the products exactly at the cap appear and the ones a rupee over don't.
- **Why:** with the normal limit and caps, a boundary product can be missing because of the brand cap or
  the result limit rather than its price. That makes the check meaningless. The first run showed this: the
  ₹5,000 STEM case had more than 12 matches.

### D23. The sponsored expectation is "shown", not "labelled"
- **What:** the reported check is "the qualifying sponsored product is shown, on merit or in the paid slot".
  The run says which:
  - syn-020 for its age band and category: on merit;
  - syn-020 for its age band only: in the paid slot.
- **Why:** by design, no paid slot is used when the sponsored product already ranks on merit. The first
  version expected a label and failed for the right behaviour.

### D24. `--compare` default
- **What:** `--compare` with no argument compares the defaults with interest 25. `--compare '<json>'` compares
  any partial weight set. It prints the queries whose top 3 changed. The defaults are never changed.
- **Finding:** interest 15 → 25 changed 0 of 48 top-3s, and gift 20 with age-fit max 10 changed 1. On this
  catalogue the filters decide far more than the weights, so tuning weights on synthetic data would teach
  little. This supports keeping them provisional.

## Phase 4: tests and docs

Owner sign-off on 2026-11-28: "Commit this phase and move to the next phase."

### D25. Smoke tests are tied to the generator's own case list
- **What:** the new smoke tests read `makeSyntheticProducts().cases` rather than hard-coding `syn-` ids.
  - Determinism: two runs with base dates 3 days apart must give identical ids and identical products;
    only the dates may differ.
  - The visible count must fall by exactly 3 at +10 and 3 more at +26.
  - Boundary products are checked with the price filter isolated (room for 20, no caps), as in D22.
- **Why:** if the layout tables in `lib/synthetic.ts` change, the tests follow the generator's own list
  instead of breaking on renamed ids. Running determinism across different base dates shows that only
  dates depend on the clock.

### D26. The weights test was not repeated
- **What:** the brief's Phase 4 asks for a test that the weights refactor changes nothing. That test went in
  during Phase 2 (D17): scores are pinned to the old formula, with its literal numbers inside the test.
- **Why:** a second copy would only duplicate it.

### D27. Doc and page changes
- **What:**
  - `06-demo-internals.md`: file map (`lib/synthetic.ts`, the three test scripts), the v6 key and v5
    carry-over, the Ops switch, the run commands.
  - `07-experiments.md`: a harness paragraph for B1-B4, `--compare` examples for B1 and B3, gift cases for
    B2, the cache-key note for B4.
  - `docs/CLAUDE.md`: `test:ranking` in the commands, and rule 7 says to run it after ranking, gate or seed
    changes.
  - How it works: one "Synthetic test catalogue" entry in the click-through table.
- **Why:** the brief, plus the owner's standing wish to keep How it works in step with behaviour.

## Findings (not fixed; for the owner to decide)

- **F1 (fixed, see D28). `visibility()` checks less than the publish gate.** A published product stays visible to parents
  when any of these happens later:
  - its photo is removed;
  - its brand is not on file;
  - its brand's authorisation expires.

  Banyan Books today: authorisation expired 35 days ago, yet "Picture book box set" and "Illustrated space
  atlas" are live. The scraper refuses to refresh them, so they will eventually go stale (30 days), but
  until then they show. Decide whether visibility should also require a current brand authorisation (and a
  photo and brand).
- **F2 (fixed, see D31). The docs disagree on when the dino puzzle goes stale.** `docs/docs/04-ranking-and-gate.md` says +10
  days; the Ops page note says +7. It is checked 24 days ago, so it goes stale at +7.
- **F3. `config/CLARIFY-CONFIRM-DETAIL.md` and `scripts/session-start.sh` are missing** from dev-agent-skills,
  although `AGENTS.md` points at both. The checks were run by hand this session.
- **F4 (fixed, see D30). "who is 3" loses the age.** The rules parser reads "gift for my nephew who is 3" with no age (only
  recipient and gender). "my 3 year old nephew" works. Parser work was out of scope here.
- **F5 (fixed by backfill, see D32 and D33). The brand cap shrinks big result lists.** For "3-5 building" with room for 12, only 5 results come back
  (4 at +26). Seven of the cell's products are Alder's, and the cap of 2 removes the rest. With real
  products, a dense cell dominated by a few brands will look thin to parents.
- **F7 (fixed, see D35). Hinglish possessives read as the parent's own child.** "bhai ka beta" or "didi ki beti" gives recipient
  `own`, because `beta`/`beti` are own-child words. Found while fixing F4. Not fixed: the D30 relatives rule
  covers the English forms only.
- **F6 (fixed, see D34). Chat pills draw on products parents can't see.** Before any results, the interest pills count every
  product, including drafts and hidden ones (`relevantInterests` in `lib/chat.ts`). The "Can be personalised"
  pill appears when any product is `published`, even if that product is hidden. So a pill can lead to a
  result list that doesn't contain what it offered. Found while fixing F1. Logged, not fixed, by the owner's choice.

## Gap fixes

### D28. Visibility checks brand, authorisation and photo, through helpers shared with the gate (F1)
- **What:**
  - `lib/gate.ts` has three helpers: `brandOnFile`, `authorisationCurrent` and `photoSet`. `publishGate` uses
    them for its name-and-brand, photo and authorisation checks (labels and details unchanged).
  - `visibility` uses the same helpers to hide a published product, with reasons "Brand not on file",
    "Brand authorisation expired on <date>" or "No brand authorisation on file", and "No photo".
  - An unknown brand shows both the brand reason and the authorisation reason, the same way the gate fails
    both checks.
  - Search, cert search, the product page, saved items, wishlist pages and `/out/[id]` already go through
    `visibility()`. The History page listed names of past results without checking; it now shows only names
    of products that are still visible.
- **Why:**
  - Before this, a product passed the gate once and stayed live after its authorisation expired.
  - The shared helpers mean adding a "must hold to be live" condition in one place covers both.
  - A comment above the helpers says so.
- **Effect:**
  - Banyan Books' "Picture book box set" and "Illustrated space atlas" are hidden at every offset.
  - Visible products: hand-made only 21/20/19 → 19/18/17 at +0/+10/+26; with synthetic 174/170/166 →
    172/168/164.
  - The ranking drop-out schedule doesn't change: it counts synthetic products only, and Banyan has none.
  - `spec-books-3` still returns 3 results.
  - No change to the shape of saved data, so no `DATA_VERSION` or `KEY` bump.
- **Tests:**
  - Smoke F1a-F1e cover: expired, missing and renewed authorisation; photo removed and restored; unknown brand
    and restored; story box absent from search; and gate/visibility agreement for every published product in
    both catalogues at +0/+10/+26.
  - `ranking-eval.ts`: the independent oracle reads brand, authorisation and photo straight from the data.
  - New hard property: "no product with expired authorisation, missing photo or missing brand appears". It
    checks every result and every product in the catalogue.

### D29. The production schema gets the same rule
- **What:**
  - `docs/docs/schema.sql` `product_visible` requires `photo_asset_id IS NOT NULL` and a current
    `brand_authorisation` row.
  - `sweep_catalogue()` suspends with "No photo" or "Brand authorisation missing or expired".
  - `02-database.md` lists both conditions.
  - "Brand on file" needs no SQL check, because `brand_id` is `NOT NULL` with a foreign key.
- **Why:** the production backend is built from this file, and it had the same gap as the demo. Owner approved.

### D30. Parser: bare ages, relatives' children, -ing interest words (F4 and the four long-message failures)
- **What:**
  - **Bare age** (`BARE_AGE_RE` in `lib/parser.ts`): a 1-2 digit number counts as an age only straight after a
    child word and "is"/"was" (optionally "who/that is"), after "who's", or after a glued "'s" (he's, she's,
    son's, nephew's...).
    - Child words are the ones in the brief plus the Hinglish child words already in the lexicon.
    - It doesn't count when the number is followed by currency, k/hundred/thousand/hazaar, months/mahine,
      days/weeks, am/pm/o'clock, pieces, a unit of size, or kids/children/people.
    - It is the lowest-priority pattern in `explicitAges`.
  - **Relatives** (`RELATIVE_CHILD_RE`): "<sister|brother|friend|cousin|neighbour|colleague|aunt|uncle>'s
    <son|daughter|kid|child|boy|girl|baby|toddler>" sets recipient = gift.
  - **Interest words added** (`lib/lexicon.ts`, existing vocabulary): `painting`, `drawing`, `colouring` → art;
    `building`, `block` → building; `roleplay` → pretend.
  - **Example message:** "something for a kid who is 4" was the standing "the rules can't read this" example
    in smoke tests, the Ops page note and How it works. It is now "something for a kid in their fourth year".
- **Why:**
  - Requiring a child word right before "is" keeps "my budget is 3000", "it is 2 days away" and "size 5 shoes"
    from becoming ages.
  - Putting the rule inside `explicitAges` means "son is 10 and daughter is 4" asks which child, the same as
    "my 4 and 9 year olds".
  - Gender already came out right for relatives: "sisters"/"brothers" (apostrophe stripped) don't match the
    gender words, so only the child word counts.
  - Interest candidates were each tried against the hand labels. These were dropped because each broke a
    label: `construction` ("constuction set" is labelled no interest), `instrument`/`musical` ("instrument for
    a 4 year old"), `reading` ("into music and reading" is labelled music only). `dress up` and `storybook`
    were left out, with no case either way.
- **Effect:**
  - Same 214 cases: 209 → 213 passed. Model share 15.4%, unchanged.
  - With 21 new hand-labelled cases: 234/235, slot accuracy 99.8%, model share 14.0%. No bucket went down.
  - `FLOOR` is raised to 0.998 / 234.
  - The pirate injection case stays with the model.
- **Not done:** Hinglish possessives (finding F7).

### D31. The dino puzzle goes stale at +7, pinned by a test (F2)
- **What:**
  - The dino puzzle's `lastCheckedAt` is 24 days before the demo's today. `visibility()` hides a product when
    more than `STALE_DAYS` (30) days have passed, so it is visible at +6 and stale from +7.
  - `04-ranking-and-gate.md` said +10; it now says +7. The Ops note already said +7. How it works doesn't
    mention it.
  - The old smoke test ("stale at +10d") still holds and stays, relabelled "still stale"; its comment now says +7.
  - A new smoke test works out the day from the seed (`STALE_DAYS − days since check + 1`), checks the switch at
    +6/+7, and reads `04-ranking-and-gate.md` and `app/admin/ops/page.tsx`: both must state that same day.
- **Why:**
  - The docs can't drift silently again: changing the seed or either text without the other fails `test:logic`.
  - Checked by setting the doc back to +10 by hand: the test failed, then the doc was restored.

### D32. What the diversity caps cost, measured (F5). The decision is the owner's.
- **What:**
  - `ranking-eval.ts` has a new REPORTED section, "Diversity caps". It never fails the run.
  - For every query (boundary cases excluded, as they already turn the caps off), it re-runs the same search
    three times: brand cap off, category cap off, and both off. It counts the products each cap alone kept off
    the list, and the queries left short of their limit because of the caps (top 5).
  - It names the 3-5 building cell as an example.
  - The caps (`maxPerBrand` 2, `maxPerCategory`) are unchanged.
- **Result** (synthetic catalogue, DUMMY data):

  | Offset | Brand cap removed | Category cap removed | Queries short of the limit because of the caps |
  | --- | --- | --- | --- |
  | +0 | 9 products, 4 queries | 6 products, 4 queries | 1 of 42 (6 results) |
  | +10 | 9 products, 4 queries | 6 products, 4 queries | 1 of 42 (6 results) |
  | +26 | 9 products, 5 queries | 6 products, 4 queries | 1 of 42 (5 results) |

  - The one short query is the example, `brand-building-4-wide` (3-5 building, room for 12): 5 shown of 11
    eligible (4 of 9 at +26). Alder owns 7 of the 11, and the brand cap removes 6 (5 at +26).
  - The category cap never shortens a list. It only swaps products in vague queries, where other categories
    fill the gap.
  - In the other cap-affected queries (vague-11, vague-13, int-dino-4-1000, int-slots-building-9,
    gift-birthday-5, gift-nephew-3, brand-building-4-vague, plus repeat-vague-4 at +26), the caps change which
    products show but the list stays full.
- **Options:**
  1. **Keep the cap as it is.** Simplest. Lists stay varied, but a cell dominated by one brand looks thin:
     5 of 12 here.
  2. **Relax before "no match" (backfill).** Pick with the cap as today. If the list is still short of the
     limit, fill the rest from the capped-out products in score order. The top of the list stays varied, and
     no eligible product is held back while there is room for it.
  3. **Raise the cap when one brand dominates a cell** (for example, the cap rises to 3-4 when one brand owns
     more than half the eligible products). More rules and a threshold to tune, and still possibly short.
- **Recommendation:** option 2.
  - It changes only the 1 query in 42 that is actually short, and leaves the other 41 lists exactly as they are.
  - It needs no new threshold.
  - It matches the "never a dead end" rule already used for relax pills.
  - It would also change the hard check "diversity caps" (which assumes the cap always holds), so it needs its
    own decision.
  - The numbers come from dummy data, and real catalogues may have more brand-dominated cells. **Not changed:
    the owner decides.** The owner chose option 2 on 2026-11-30; see D33.

### D33. Backfill when the diversity caps leave a list short (F5, option 2 of D32)
- **Decided by:** the owner, 2026-11-30.
- **What:**
  - `search()` in `lib/rank.ts` picks with the caps exactly as before. Products over a cap are held back in score
    order. If the list is still short of the limit, a second pass fills the rest from them, marked `backfill: true`.
  - `RANK_WEIGHTS`, `maxPerBrand` and `maxPerCategory` are unchanged. The cap counters are not touched by
    backfill, so the sponsored slot still respects the caps. If a sponsored product is inserted, the last card
    (a backfill one when present) is pushed out, as before.
  - The hard check "max 2 per brand" (and per category) now reads "before backfill". Two new hard checks:
    "backfill only after every capped pick, and only over a cap" and "no room left empty while an eligible
    product is held back" (shown = min(limit, eligible, 20)).
- **Result:** `brand-building-4-wide` goes from 5/12 to 11/12 (all 11 eligible; 6 by backfill), and from 4 to 9
  at +26. The other 41 queries are unchanged; the report shows 0/42 queries short. ALL HARD CHECKS PASS.
- **Checked:** with the backfill loop disabled, "no room left empty" fails at every offset.
- **Not done:** no "more from this brand" label on backfilled cards.

### D34. Chat pills count only visible products (F6)
- **What:** `relevantInterests` in `lib/chat.ts` builds its pool from products that pass `visibility()`, and the
  "Can be personalised" pill appears only if a visible product can be personalised (before: any published one).
- **Tests:** smoke F6 hides every product with the first offered interest (and every personalisable product) by
  removing the photo, and checks that both pills disappear and every interest pill is carried by a visible product.
  With the old code, three of the four F6 checks fail.

### D35. Hinglish "<relative> ka/ki/ke <child>" is a gift (F7)
- **What:** `HINGLISH_RELATIVE_CHILD_RE` in `lib/parser.ts`, checked right after the English relatives rule (D30).
  Relatives and child words are two new lists in `lib/lexicon.ts` (`HINGLISH_RELATIVES`: bhai, didi, behen, dost,
  chacha, mama, mausi, bua, padosi and similar; `HINGLISH_CHILDREN`: beta, beti, bachcha, ladka, ladki and
  similar). These are parser words, not new vocabulary values. Gender still comes from the child word.
- **Golden:** 6 new hand-labelled Hinglish cases, including "mera beta 4 saal ka hai" staying `own`. 240/241,
  slot accuracy 99.8%, model share 13.7%. `FLOOR` raised to 240. With the rule removed, 5 of the 6 fail.
- **Not done:** "beta ka birthday" is read as a gift because "birthday" is a gift word; that is older than this
  change and was left alone.

### D36. The owner in "X's Y" does not set gender; "beta ka birthday" stays a gift
- **Decided by:** the owner, 2026-11-30 (both points).
- **What:**
  - `GENDERED_OWNER_RE` in `lib/parser.ts` drops a gendered owner word right before a person word (optionally
    after best, close, little, school, new or old) before gender is counted: "daughters classmate", "sons best
    friend" after `norm()`. Gender then comes only from the child the gift is for, and from pronouns.
  - Before: "birthday party for my daughter's classmate" gave girl; "my son's friend turns 7" gave boy; "for my
    daughter's friend, he is 6" gave no gender (girl and boy cancelled out). After: none, none, boy.
  - Gender is wording only, so ranking is not affected. No new vocabulary values.
- **Golden:** 5 new hand-labelled cases. Three use `gender: undefined`, an explicit label that gender must come
  back empty (the scorer checks an optional key whenever it is present in the label). 245/246, slot accuracy
  99.8%, model share 13.4%. `FLOOR` raised to 245. With the rule removed, 4 of the 5 fail.
- **"beta ka birthday" is read as a gift, and that is intended.** The existing hand labels already treat a
  birthday present as a gift ("she is 2 days away from her birthday", "janamdin ke liye gift, beti 6 saal"),
  and ranking then favours giftable products, which suits a birthday present for one's own child too. No change.

