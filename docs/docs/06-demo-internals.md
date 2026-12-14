# 06. Demo internals

## File map

| Path | Role |
| --- | --- |
| `lib/types.ts` | All types, vocabularies (BANDS, BUDGETS, CATEGORIES, INTERESTS), status stages, `Data` root object |
| `lib/seed.ts` | `makeSeed(now, { synthetic })`: 6 brands (Banyan's authorisation expired on purpose), ~27 hand-made products across all stages, evidence, profiles, reason lines, routes, status log; appends the synthetic catalogue when `synthetic` is true (the default). `reseedCatalogue` rebuilds the catalogue while keeping the person's own data. `DATA_VERSION` = saved-data version (6) |
| `lib/synthetic.ts` | `makeSyntheticProducts(base)`: about 200 generated **dummy** products (ids `syn-`, `synthetic: true`, brands `b-syn-*`) with a seeded PRNG, so the same catalogue comes out every run. Planned dense and thin cells, brand skew, boundary prices, and deliberate stale, expiring, suspended, no-photo, no-brand and claim-without-evidence cases (listed at the top of the file and returned as `cases`). Never export to a production database |
| `lib/fixtures.ts` | 10 dated saved brand pages (Shopify JSON, JSON-LD, CSV, custom HTML) generated from specs |
| `lib/parser.ts` | Rules parser (normaliser, negation, conflicts, corrections, confidence), when to call a model, simulated model parser, real-model schema/validation/merge, cache key, missing-detail list, related search for advice |
| `lib/lexicon.ts` | Word lists for the parser: categories, interests, Hinglish, number words, negation cues |
| `app/api/parse/route.ts` | The only server code: calls Claude Haiku for the real parser model. Off unless `ANTHROPIC_API_KEY` and `PARSER_MODEL_ENABLED=1` are set |
| `lib/rank.ts` | Search, scoring, diversity, sponsored slot, reason pick, relaxations, cert search, impressions/exposure |
| `lib/chat.ts` | `runTurn(d, chat, event)`: the whole turn as a pure function. Pills, guards, intents, responses |
| `lib/gate.ts` | Demo clock, evidence currency, claim lint, publish gate, visibility |
| `lib/admin.ts` | `moveTo` stage transitions, `recordSpend` (spend alerts + auto kill-switch), `chatMetrics` |
| `lib/scraper.ts` | Adapters, regression, `scrapeUrl`, `refreshBrand`, `approveDiff` |
| `lib/csv.ts` | CSV parse/serialise, brand sales report import (`parseSalesCsv`) |
| `lib/wishlist.ts` | Share-link codes for wishlists (preset title + product ids only) |
| `lib/store.tsx` | `AppProvider`, `useApp()`: state + localStorage + login modal + toasts. The only browser-aware lib file |
| `components/` | `Shell` (top bar, toggles), `bits` (cards, badges), `Inspector` (pipeline per turn) |
| `app/page.tsx` | Chat |
| `app/p/[id]`, `app/out/[id]` | Product page, click-out |
| `app/saved`, `history`, `account` | Parent account (fake Google login, consent, child profiles, wishlist sharing, deletion request) |
| `app/w/[code]` | Public shareable wishlist page |
| `app/how-it-works` | Two-lane diagram, real-vs-faked table, B2/B3/B4/B5 click scripts, cost sketch |
| `app/admin/*` | Pipeline board, product editor (`p/[id]`), scraper, diff queue, CSV, events, ops |
| `scripts/smoke.ts` | Logic smoke tests (`npm run test:logic`) |
| `scripts/golden.ts`, `golden-cases.ts` | Parser accuracy on labelled messages (`npm run test:golden`) |
| `scripts/ranking-eval.ts`, `ranking-cases.ts` | Ranking evaluation on the synthetic catalogue at clock offsets 0, +10, +26 (`npm run test:ranking`; `--compare` for weight sets) |

## State model

- One `Data` object (type in `lib/types.ts`) holds everything: brands, products, evidence, profiles,
  reasons, routes, diffs, status log, redirect events, scrape runs, user, saved, history, child profiles
  (`children[]`), consents, deletion requests, impressions, chat sessions, brand sales, and `ops`.
- `useApp()` exposes `d` (data), `update(fn)` (mutate a draft then persist), `chat`, `chatId`,
  `send(text, acts?)`, `act(action)`, `newChat()`, `reset()`, login helpers and `toast`.
- Persistence: `localStorage["wfk-demo-v6"]` (bumped with `DATA_VERSION` in `lib/seed.ts` on each saved-shape change). Saved v5 data is carried forward once: account, saved items, history, child profiles, consents, events, sales and Ops settings are kept and the catalogue is rebuilt. Browser-only extras:
  `wfk-guest-day` (guest typed messages today on this device) and `wfk-bought-<code>` (wishlist marks). Seed version `v` mismatch -> reseed. Every visitor has an
  independent copy, so a shared Vercel link never mixes people's changes.
- `runTurn` returns `{ chat, shownIds, llmCostRs, history? }`; the store counts impressions from
  `shownIds`, counts the chat's turns in `chatSessions`, records spend (`recordSpend`, which may raise
  alerts and switch the model off) and appends history only when signed in.

## Ops switches (Admin > Ops)

| Switch | Effect |
| --- | --- |
| Demo clock +N days (`clockOffsetDays`) | Time-travels evidence expiry, staleness, scraper dates |
| Parser model (`parserModel`) | Simulated (default) or Real (Claude Haiku via `/api/parse`); shows whether the route is configured |
| Model kill-switch (`llmDisabled`) | Typed turns that would call the model fall back to rules. Also set automatically at 100% of a cap |
| Model daily cap / monthly budget (`dailyCapRs`, `monthlyBudgetRs`) | Alerts at 50/80/100%; 100% switches the model off |
| Result counts (`limitSpecific`, `limitVague`) | 3 / 6 by default, 1–12 |
| Guest messages per device per day (`guestDailyCap`) | Across chats; then a sign-in prompt (pills still work) |
| Sponsored slot on (`sponsoredOn`) | Master switch for the position-2 paid slot (never breaks the 2-per-brand/category caps) |
| Synthetic catalogue (`syntheticCatalogue`) | On by default: adds about 200 generated test products. Switching rebuilds the catalogue only (product, evidence and approval edits are lost; account, saved items, history, child profiles and Ops settings are kept) |
| Exposure warning % / minimum per cell | Thresholds for the Exposure and catalogue-depth panel |
| Break adapter (`breakAdapter`) | Makes regression fail (simulated adapter bug) |
| Guest / signed-in turn cap | Tests the guard message and sign-in prompt |
| Reset demo data | Reseeds and clears the chat |
| Annotations, Inspector | UI explainers (top-bar toggles) |

## Run and verify

    npm install
    npm run dev
    npm run test:logic       # fast, no browser
    npm run test:golden      # parser accuracy floor
    npm run test:ranking     # ranking properties on the synthetic catalogue; exits 1 on a hard failure
    npx tsx scripts/ranking-eval.ts --compare '{"interest":25}'   # which queries change their top 3
    npm run build            # must be green before deploy

Deploy: `vercel deploy --prod` from this folder (linked to the `whatsforkidsdemo` project; no env vars).
`main` holds what is deployed; feature work goes on branches. Pages are `noindex`; use Vercel
Deployment Protection for a team-only link.

## Conventions

- Plain CSS in `app/globals.css`; no UI library. TypeScript strict.
- Dates in the demo are ISO strings and derive from `todayOf(d)` (never `new Date()` directly in logic), so
  time-travel works everywhere.
- Money in the demo is rupees (integers). Production is paise.
- When changing seed shape: bump `v` in `lib/seed.ts` and `KEY` in `lib/store.tsx`.

## Porting `lib/` to the real backend

| Demo | Production |
| --- | --- |
| `Data` in localStorage | Postgres (see `migrations/` and `02-database.md`); `lib/*` functions take a repository instead of `Data` |
| `evidenceCurrent`, `visibility`, `publishGate` | `evidence_current`, `product_visible`, `publish_gate()` + trigger |
| in-process cache `Map` | in-process LRU keyed `version:date:slotKey` |
| `llmParse` simulated (Real mode optional) | real model call returning slot JSON, validated against lookup tables (built: `/api/parse` + `validateModelSlots`) |
| fixture lookup fetch | `Fetcher` interface (undici, robots, rate limit, SSRF) |
| `runTurn` pure function | same, behind an API route; session caps from `session` table |
| fake login/consent | Auth.js Google + `consent_record` with client-defined verification |
