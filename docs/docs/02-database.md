# 02. Database design (as built in M1)

Target: Postgres 16. **The migrations in `migrations/` are the source of truth** (numbered SQL files with up and
down sections, applied by `npm -w backend run db:migrate`; an applied file is never edited, and
`migrations/checksums.json` catches an edit). `docs/docs/schema.sql` is a generated `pg_dump --schema-only` of the
migrated database (`npm -w backend run db:dump-schema`), and CI fails if it differs from a fresh dump (plan PD13). The
reasons behind each table and column are comments in the migration that creates them. The demo has no database; its
`Data` type in `packages/core/src/types.ts` is the in-memory equivalent. This doc explains the design and the mapping.

## Conventions

- uuid primary keys (`gen_random_uuid()`), `timestamptz` for instants, `date` for calendar days.
- Money in paise (integer columns, `*_paise`). Core and the demo work in rupees; readers divide by 100, writers
  multiply and round (plan PD5).
- Controlled vocabularies are lookup tables; fixed state machines are enums.
- No table stores raw chat text. A conversation is stored only as coded slot JSON, enforced by a CHECK.
- Every session runs in UTC; the India day comes only from `app_today()` (next section).

## "Today" is the India calendar day (decision Q3)

Every rule that depends on the date uses the IST (`Asia/Kolkata`) calendar day of an instant: evidence expiry,
brand authorisation expiry, the 30-day staleness rule, the sponsored window (`product.sponsored_until`), CSV
`price_as_of` and sales `date` ("not in the future"), the metrics day, the retention cutoff and the model spend day
and month.

- SQL: `app_today(at timestamptz) RETURNS date` = `(at AT TIME ZONE 'Asia/Kolkata')::date`. Each rule function takes
  the instant: `evidence_current_at(at)`, `missing_evidence_at(pid, at)`, `publish_gate_at(pid, at)`,
  `product_visible_at(at)`, `sweep_catalogue_at(at)`. Only the wrappers (`evidence_current`, `product_visible`,
  `missing_evidence(pid)`, `publish_gate(pid)`, `sweep_catalogue()`) and the publish gate trigger call them with
  `now()`. A schema test (`backend/test/schema/rules.spec.ts`, "only the now() wrappers read the clock") fails if
  any other function or view reads the clock.
- TypeScript: routes and jobs take the instant from `runtime.clock`; the day is `dayOf(instant, "Asia/Kolkata")`
  (`packages/core/src/clock.ts`), kept equal to `app_today()` by a test. `backend/test/unit/clock-reads.spec.ts` fails
  if runtime code reads the system time anywhere except the listed timer defaults.
- The day changes at 18:30 UTC. Staleness counts whole India days: visible while
  `app_today(at) - app_today(last_checked_at) <= 30`.
- The demo keeps the UTC day. The parity test runs at 12:00 IST, where the two days agree.

## Principles

1. **Parser and catalogue speak one vocabulary.** Lookup tables (`age_band`, `budget_cap`, `category`,
   `interest_tag`, `occasion`) are the single source, seeded once by `0003_vocabulary_seed.sql`. A schema test keeps
   them equal to core's vocabulary. If either side drifts you get silent zero-result searches.
2. **Raw is separate from curated.** `scrape_snapshot` holds messy immutable extraction and is never read by the
   parent lane. `product` is the clean curated record. A scrape changes `product` only through an approved
   `scrape_diff` or a curator edit (scraper: M4).
3. **Matching fields are human-set.** `category_slug`, `age_min/max_months`, `product_interest`, reason lines and
   profiles are curator work. The scraper fills factual fields only (name, price, image, description, availability).
4. **Coded only for anything about parents.** `history_entry.slots` and `redirect_event.slots` are `jsonb` guarded
   by `slots_are_coded()`. Allowed keys: `age, category, budget, interests, recipient, occasion, gender,
   personalisable`. The values are checked too: `age` is a band slug, `budget` one of 500/1000/2000/5000 as a number,
   `category` and each of at most 2 `interests` a slug shape (`^[a-z_]{1,32}$`), `recipient` `own`/`gift`,
   `occasion` one of the three, `gender` `boy`/`girl`, `personalisable` a boolean, and the whole JSON under 256
   bytes. Free text cannot fit (finding F2). Vocabulary membership is checked in the app (`validateSlots`).
   `gender` only changes reply wording; it is never a filter or a ranking input.
5. **Rules live in the database.** The publish gate is a trigger-backed function, evidence validity and visibility
   are clock-parameterised functions with wrapper views, and expiry is a sweep function. In production SQL is the
   single authority (plan PD7); `packages/core/src/gate.ts` is the demo's copy, and the parity tests keep the two
   equal for every product.

## Entity map

    VOCABULARY   age_band  budget_cap  category  interest_tag  occasion
    ENVIRONMENT  deployment_env (dev/ci/staging/production, fixed once)  feature_flag (child_profiles off)
    PEOPLE       app_user  consent_record  child_profile(+_interest)  saved_item  history_entry  deletion_request
                 wishlist  wishlist_item   (M3)
    FILES        asset
    CATALOGUE    brand  brand_authorisation  product  product_interest  product_occasion  product_status_log
    EDITORIAL    editorial_profile  reason_line  evidence
    COMMERCIAL   purchase_route
    EVENTS       session  chat  guest_device_day  redirect_event  product_impression_day  brand_sales_report
                 llm_usage  spend_alert  metrics_daily_rollup
    SETTINGS     ops_setting (single row)
    SCRAPER      scrape_site  scrape_fixture  scrape_run  scrape_snapshot  scrape_diff   (M4)
    PLUMBING     audit_log  catalogue_state (version counter for cache keys)  cdn_purge_outbox  import_run
    VIEWS        product_age_band  product_visible  evidence_current  editorial_profile_current
                 redirect_counted  metrics_daily  metrics_product

`product_visible`, `evidence_current` and `editorial_profile_current` are whole rows of their table. A view's
column list is fixed when it is created, so a migration that adds a column to `product`, `evidence` or
`editorial_profile` must recreate the view; `rules.spec.ts` ("whole-row views keep up with their tables") fails
until it does (finding F15).

## Demo type to table mapping

| Demo (`packages/core/src/types.ts`) | Table / column | Notes |
| --- | --- | --- |
| `Band`, `BAND_MONTHS` | `age_band` | 5 rows. 13+ means 13-14 years (156-179 months). CSV accepts `age_max_months` up to 180, the open top end ("ages 6+" is 72-180) |
| `BudgetCap` | `budget_cap` | 500, 1000, 2000, 5000. Parser maps a stated number to the largest cap <= it |
| `CATEGORIES` | `category` | `synonyms` mirrors the parser's word lists |
| `INTERESTS` | `interest_tag` | Production target: about 30-50 tags, signed off by the client |
| `Occasion` | `occasion` | birthday, festival, return_gift |
| `Recipient` | `recipient_kind` enum | Only exists as a slot, not on products |
| `Slots` | `jsonb` guarded by `slots_are_coded` | Never any other key |
| `Brand` | `brand` + `brand_authorisation` | Demo inlines `authorisation`; production keeps a row per letter. "Current" = any row with `expires_on >= app_today(at)` |
| `Product.price` (rupees) | `product.price_paise` | Multiply by 100 |
| `Product.ageMin/ageMax` | `age_min_months/age_max_months` | Same unit |
| `Product.interests` | `product_interest` | join table |
| `Product.giftable` | `product.giftable` (+ optional `product_occasion`) | Used for the gift score |
| `Product.boost` | `product.curator_boost` | 0-10 |
| `Product.availability` | `availability_note` | Text "as researched" |
| `Product.sponsored.until` | `product.sponsored_until` | The only sponsored field (finding F9); used only while `ops_setting.sponsored_on` is true |
| `Product.live`, `emoji`, `color` | not stored | Demo-only |
| `Product.lastCheckedAt` | `product.last_checked_at` | Drives the 30-day staleness rule (India days) |
| `Status` / `STAGES` | `product_status` enum + `product_status_log` | `skipped_reason` required when a stage is skipped |
| `Evidence` | `evidence` | `status` pending/approved/rejected; `expires_on` null = never |
| `Profile` | `editorial_profile` | Versioned; only the latest approved version renders and counts for claims |
| `ReasonLine` | `reason_line` | `approved` boolean becomes `approved_at IS NOT NULL` |
| `Route` | `purchase_route` | One active route per product (partial unique index) |
| `Diff` | `scrape_diff` | price and availability only in V1 |
| `StatusLog` | `product_status_log` | |
| `RedirectEvent` | `redirect_event` | Route id instead of route kind |
| `HistoryEntry` | `history_entry` | Slots and product ids only (M3) |
| `ChatSession.turns`, `Chat.typed`, `Chat.pillTaps` | `chat.turn_count`, `typed_count`, `tap_count` | Typed and tap caps counted separately (finding F17) |
| `ChildProfile`, `Consent` | `child_profile(+_interest)`, `consent_record` | `verification_method` is pluggable; see "Privacy" |
| `ScrapeRun` | `scrape_run` | Demo keeps free-text `lines`; production keeps status and fields found |
| `Ops` | `ops_setting`, `llm_usage`, `catalogue_state` | Clock offset and the demo's debug switches are demo-only |

## The shared vocabulary contract (most important rule)

- A slot value is valid only if it exists in the lookup table. Model output is checked against the vocabulary
  (`validateModelSlots`), request slots by `validateSlots`, and storage by `slots_are_coded`.
- Adding an interest tag is a **three-part change**: row in `interest_tag` (with synonyms) in a new migration, the
  parser dictionary, and products re-tagged. Changing a slug later means re-tagging and re-running the parser golden
  set, so get the vocabulary signed off by the client early.
- Category is one value per product (single category slot). Interests are many-to-many, max 2 per query.

## Search (what the parent lane runs)

Visibility is decided in SQL; everything after it runs in core over an in-memory snapshot (plan 3.2, decision Q2).

1. `PgCatalogueReader` (`backend/src/readers/catalogue.ts`) loads the visible catalogue for one catalogue version
   and one India day: products from `product_visible_at($at)` with their brand and interests, their approved reason
   lines, and their current evidence (`evidence_current_at($at)`). Three queries in one repeatable-read transaction.
   The snapshot is rebuilt only when `catalogue_state.version` or the India day changes.
2. Core's `searchCatalogue` (`packages/core/src/rank.ts`) applies the cheap filters (age band overlap, budget,
   category, **personalisable**: only products with a personalisation note when the slot asks for it), scores,
   applies the diversity caps and backfill, then fills the **sponsored slot** (position 2, only when
   `ops_setting.sponsored_on` is true, only a visible product that passed the same filters, whose `sponsored_until`
   is on or after today, and never past the diversity caps), and picks each card's reason line. The demo runs the same
   function over `snapshotFromData`, so the parity test compares one code path fed by two loaders (finding F11).

Cache key: `v<catalogue version>:<India day>:<normalised slot tuple>`. The version bumps on every change to
`product`, `evidence`, `purchase_route`, `reason_line`, `brand`, `brand_authorisation`, `editorial_profile`,
`product_interest`, `product_occasion`, `asset` and `ops_setting` (finding F7). Never cache by raw message text.

At this scale no search engine, embeddings or GIN index are needed (5,000 products: snapshot in 47 ms,
`docs/perf/snapshot-5000.txt`).

## Evidence rule in SQL

- `evidence_current_at(at)` = approved and not expired at `app_today(at)`. The product page's "What we checked"
  block reads only this. No record, no line.
- `product.asserted_claims` (stored, kept by triggers on `product` and `editorial_profile`) = `age_suitability`
  always, `material` if material is present, `safety_cert` and `developmental` if the keyword patterns
  (`claims_in_texts()`, the same patterns as `packages/core/src/claims.ts`) match the product text or the latest
  approved profile, field by field. `asserted_claims(pid)` computes the same from the current rows; a test keeps the
  two equal.
- `missing_evidence_at(pid, at)` = asserted claims with no current evidence row.
- `publish_gate_at(pid, at)` returns **11 checks**: name and brand, photo, age, price, source URL, category, brand
  authorisation, approved profile, at least 3 approved reason lines, active route with disclosure, evidence. The
  demo's gate has **10**: the same without `category` (demo products always have one). Finding F1.
- `enforce_publish_gate` is an `AFTER UPDATE OF status` row trigger, so the gate reads the row as written: one
  `UPDATE` that publishes and removes the photo fails. It blocks any move to `published` that fails a check. No admin
  screen, script or import can skip it; a failing product can only be fixed.
- `sweep_catalogue_at(at)` (nightly at 01:00 IST, worker job `catalogue.sweep`) suspends published products that fail
  visibility (no photo, brand authorisation missing or expired, stale more than 30 days, no active route, evidence
  missing or expired), writes `product_status_log` with the reason, and the purge outbox gets a row per product.

**Known difference from the demo:** the demo hides such products on read (so time travel is reversible);
production hides them on read **and** suspends them overnight, so republishing must pass the gate again.

## CSV import/export contract (catalogue loadable without the scraper)

The columns and rules are defined in `packages/core/src/csv.ts` (`PRODUCT_HEADER`, `validateProductRows`).

Import header, in this order (16 columns): `id, brand, source_url, name, price_inr, price_as_of, category,
age_min_months, age_max_months, interests, material, pieces, availability_note, short_description, giftable,
curator_boost`. Export writes the same 16 plus a read-only `status` column at the end, so a curator can see the stage
(finding F12); import accepts either header and ignores `status`. CSV never publishes or unpublishes.

- `id` blank for a new product (created as `discovered`), else an existing product id. `brand` is a brand id, or a
  name that matches exactly one brand. `source_url` must be on the brand's own host and unique.
- `price_inr` above 0 with at most 2 decimals, stored as paise. `price_as_of` `YYYY-MM-DD`, not after today (India).
- `category` and each pipe-separated `interests` slug must exist in the lookup tables (at most 10 interests, no
  repeats). Ages are whole months, `0 <= min < max <= 180`, or both blank.
- Every row is checked and every error reported with its line number (the header is line 1), column and a fixed
  code. **If any row has an error, nothing is written.** At most 500 data rows and 2 MB per file. Error messages
  never repeat a cell's value.
- Export prefixes a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return with `'`; import removes
  exactly one such prefix, so an export re-imports byte for byte (finding F13).
- Run it with `npm run csv:import -- --file <f.csv> --by <email>` and `npm run csv:export -- --out <f.csv>`; the
  import is queued for the worker and recorded in `import_run` and `audit_log`.

## Brand sales report import (plan 8.5, decision Q5)

Header `date,brand_id,product_id,order_ref,amount_inr` (`SALES_HEADER`). `npm run sales:import -- --file <f.csv> --by
<email>`.

- `product_id` is **our product id or the product's `source_url`**. An id is matched case-insensitively; a URL must
  match the stored `source_url` exactly (same scheme, host, path, query and trailing slash). The row stores our id.
- A product that matches neither is reported as `unknown_product` with its line number; a product of another brand
  as `product_brand_mismatch`. Also checked: the date (not after today), the brand id, a non-empty `order_ref`, the
  amount (above 0, at most 2 decimals, stored as paise), and duplicate `(brand_id, order_ref)` within the file or
  already imported (`duplicate_order_ref`; an order named once by id and once by URL is still a duplicate).
- All or nothing, as for products. The unique key on `(brand_id, order_ref)` is the last guard.

## Privacy-related behaviour

- Account deletion cascades all user tables (`ON DELETE CASCADE`) and records a `deletion_request` (no FK, because the
  user row is gone). Backups age out within 30 days; say so in the confirmation.
- `app_user` keeps `google_sub`, `email` and `role` only. The Google display name is not stored (finding F34,
  migration `0020`).
- Withdrawing consent (setting `consent_record.withdrawn_at`) deletes every child profile of that parent in the same
  transaction; a withdrawal cannot be undone (new consent is a new row), and a child profile can only be created on
  the same parent's current consent (finding F33, migration `0019`). Child profiles also need
  `feature_flag.child_profiles`, which is off (and stays off in production until the client confirms the verification
  standard in writing).
- `redirect_event` and `history_entry` hold coded slots only. `session` holds salted, daily-rotating hashes used only
  for caps. `session`, `chat` and `guest_device_day` rows are deleted after 30 India days, after their counts are
  rolled up into `metrics_daily_rollup`.
- Evidence documents and authorisation letters are private objects (`asset.storage_key`), served by signed URL only
  (M2). Product photos are served through `/img/:assetId` only while the product is visible.

## Planned for later milestones, or not designed yet

- **Wishlists (M3).** The tables `wishlist` and `wishlist_item` exist: a random `share_code` that carries no data, and
  the items in a table. The demo's share code encodes product ids instead; production does not copy that (finding
  F8).
- **Sponsored placement.** The ranking logic ships, on `product.sponsored_until` only (the reserved
  `purchase_route.sponsored` column of the old design file is not created by `0009`; finding F9). `ops_setting.sponsored_on` defaults to false
  and is turned on only after a priced change under Clause 3 (decision Q4); every start of the backend logs its value.
- Not designed yet: sale/order tracking beyond brand-reported CSVs, multilingual content, realtime stock, SEO landing
  pages. All are priced changes under Clause 3.
