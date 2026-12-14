# Production backend plan

Status: plan only. No backend code, no `backend/`, `packages/`, migrations or Docker files exist yet.
Written 2026-12-09 on branch `feat/prod-backend` (same commit as `feature/thoughts-questions`, `57469a6`).
Inputs read: `AGENTS.md`, `docs/CLAUDE.md`, `docs/docs/01` to `06`, `docs/docs/schema.sql` (41 tables, 4 views,
7 functions), `docs/docs/Thoughts&Questions.md`, the three files in `plans/`, every file in `lib/`,
`app/api/parse/route.ts`, `app/out/[id]/page.tsx`, `app/admin/csv/page.tsx`, `app/how-it-works/page.tsx`,
`scripts/*` and `docs/scripts/schema-check.mjs`. `claude/system-design-v1.md` was not visible, so it was skipped.

**Terms used throughout**

- **Demo**: the current Next.js app in this repo. It keeps all data in the browser (`localStorage`).
- **Core**: the new package `packages/core` (npm name `@wfk/core`). It holds the pure logic that both the demo and the
  backend import.
- **Backend**: the new production app in `backend/` (Next.js web plus API) and its worker process.
- **Worker**: a separate Node process that runs background jobs from a Postgres queue (pg-boss).
- **Slots**: the coded `Slots` object from `lib/types.ts` (age band, category, budget, interests, recipient, occasion,
  gender, personalisable). It is the only thing stored about a conversation.
- **Snapshot**: an in-memory copy of the visible catalogue for one catalogue version and one day (section 3).
- **Clock**: an object that says what time it is. The demo's clock can be moved forward; tests use a fixed one.
- **Parity**: the demo's logic and the production logic give the same answer for the same data and query.
- **IST**: India Standard Time (`Asia/Kolkata`, UTC+5:30).
- **Gate**: the publish gate, the checks a product must pass before it can be published.
- **Visibility**: the checks a published product must still pass to be shown to parents.
- **M1 to M4**: milestones. M1 is the first deliverable; M2 to M4 follow.

---

## 1. Summary and scope

### What M1 delivers

1. **A workspace monorepo.** The demo moves to `apps/demo` and keeps passing `test:logic`, `test:golden`, `test:ranking`
   and `build`, and keeps deploying to Vercel.
2. **`packages/core`.** One copy of the types, vocabularies, parser, lexicon, ranking, gate and visibility rules, chat
   turn and CSV helpers. The demo and the backend both import it.
3. **Postgres 16 schema as numbered SQL migrations** (16 files, section 4), with up and down scripts, schema tests, a
   synthetic-data block in production, and clock-parameterised rule functions.
4. **Search parity.** An automated test proves that the backend, reading from Postgres, returns exactly what the demo
   returns for every case in `scripts/ranking-cases.ts` at clock offsets 0, +10 and +26 days. Tolerance: zero
   differences.
5. **APIs:** `POST /api/chat/turn`, `GET /api/products/:id`, `GET /api/meta`, `GET /img/:assetId`, `GET /out/:id`
   (click-out with redirect-event log), `GET /api/health`.
6. **CSV import and export** of products, and import of brand sales reports, run as a CLI that queues a worker job.
   The catalogue can be loaded without the scraper.
7. **Docker Compose** for dev and production (web, worker, Postgres 16, MinIO in dev, Caddy, nightly backup), a CI
   pipeline, a first `providers.md`, and a restore drill runbook.

### What M1 leaves out on purpose

Admin UI, Google login, staff roles, parent accounts, saved items, history, consent records, child profiles,
wishlists, the scraper, and production hardening of the model route beyond what the chat turn endpoint needs. They
are planned at lower detail in section 9. The parent-facing production UI is not in any milestone you listed; see
open question Q1.

### Done criteria for M1

- All three demo suites and `npm -w apps/demo run build` pass on every commit of the move (section 2).
- `npm run db:migrate` builds an empty Postgres 16 database from `migrations/`; `npm run db:migrate:down` to zero
  and up again leaves a schema identical to the first run (compared with `pg_dump --schema-only`).
- `npm run test:schema`, `npm run test:parity`, `npm run test:api`, `npm run test:privacy`, `npm run test:security`
  pass in CI against a real Postgres 16 service.
- Parity report shows 0 differences over 48 cases × 3 offsets (144 runs) plus the gate and visibility comparison
  for every product.
- `EXPLAIN (ANALYZE, BUFFERS)` output for the snapshot query at 5,000 synthetic products is committed under
  `docs/perf/` and the load completes in 500 ms or less on the CI runner (section 4.6).
- The load test sustains 50 concurrent guest sessions with the targets in section 11.8 (both PROVISIONAL until the
  Schedule B1 text arrives, Q6).
- The synthetic-data block is proven by a test that fails if the block is removed (section 4.7).
- Each of the 9 hard constraints maps to at least one mechanism and one test (table in section 11.1).
- Staging runs on the VPS with the synthetic catalogue loaded and the M1 acceptance script (section 11.9) passing.

### Assumptions (assumed; change if wrong)

| # | Assumption | What changes if wrong |
| --- | --- | --- |
| A1 | Auth.js with Google login. Staff roles (curator, approver, owner) come from an allowlist. Parents sign in with Google too. | M2 auth task and `app_user` columns. |
| A2 | English only. Ages 0 to 14 in bands 0-2, 3-5, 6-8, 9-12, 13+. Budgets 500, 1000, 2000, 5000. | Vocabulary seed migration, parser, golden set. |
| A3 | 2 to 3 developers, 6 to 8 weeks in total, as in the original design. | Work breakdown and parallel lanes (section 12). |
| A4 | The model route stays server-side, Claude Haiku 5.5 (`claude-haiku-5-5`), 2 s timeout, rules result as fallback. Production reads the key from the server environment and the spend caps from the database. | Section 6.6. |
| A5 | CI is GitHub Actions, since the repo's remote is GitHub. | Section 10.2 commands stay; only the workflow file changes. |
| A6 | One web container and one worker container on one VPS in M1. | In-process caches and the in-process per-IP limiter (section 6.4) need a shared store if there are more. |
| A7 | Product photos may be served publicly through `/img/:assetId` for visible products. Evidence PDFs and authorisation letters are signed-URL only. The bucket itself stays private. | Section 6.3. |
| A8 | The deployment's calendar day is the IST day. | Section 4.5 and parity setup (open question Q3). |

---

## 2. Repo and workspace layout

### 2.1 Target tree (end of M1)

```
whats-for-kids-demo/                 repo root (keeps its name)
├── package.json                     NEW root: private, "workspaces": ["apps/*", "backend", "packages/*"]
├── package-lock.json                regenerated at the root (one lockfile)
├── tsconfig.base.json               NEW shared compiler options
├── AGENTS.md  .agents-md.sha256     unchanged location
├── docs/                            unchanged location (docs/CLAUDE.md, docs/docs/*, docs/scripts/*)
├── plans/                           unchanged location
├── providers.md                     NEW provider register (section 10.6)
├── apps/
│   └── demo/                        MOVED: app/, components/, lib/, scripts/, public/ (if any),
│                                    next.config.mjs, tsconfig.json, package.json, next-env.d.ts
├── packages/
│   └── core/
│       ├── package.json             name "@wfk/core", "type": "module", "exports" map to src/*.ts
│       ├── tsconfig.json
│       └── src/
│           ├── types.ts  lexicon.ts  parser.ts  rank.ts  gate.ts  chat.ts  csv.ts  wishlist.ts
│           ├── clock.ts             NEW Clock, dayOf()
│           ├── ports.ts             NEW CatalogueSnapshot, readers, stores, sinks
│           ├── snapshot.ts          NEW snapshotFromData() (in-memory implementation)
│           ├── validate.ts          NEW strict Slots and CSV validators
│           ├── claims.ts            NEW claim keyword patterns (single source for TS and SQL test)
│           ├── scraper/adapters.ts  SPLIT from lib/scraper.ts (pure adapters and regression)
│           └── demo-data/           seed.ts, synthetic.ts, fixtures.ts (dev, CI and staging only)
├── backend/
│   ├── package.json                 name "@wfk/backend"
│   ├── next.config.ts               output "standalone", outputFileTracingRoot = repo root
│   ├── app/api/...                  route handlers (section 6)
│   ├── app/out/[id]/route.ts        click-out
│   ├── app/img/[assetId]/route.ts   product photos
│   ├── src/db/                      pool, Kysely instance, generated types.ts
│   ├── src/readers/                 PgCatalogueReader, PgProductReader
│   ├── src/stores/                  PgCapStore, PgSpendStore, PgEventSink
│   ├── src/model/haiku.ts           model call (moved from apps/demo/app/api/parse/route.ts logic)
│   ├── src/config.ts                env validation and startup checks
│   ├── src/log.ts                   logger with redaction
│   ├── worker/index.ts              pg-boss worker entry
│   ├── worker/jobs/                 csv-import.ts, sales-import.ts, sweep.ts, cdn-purge.ts
│   └── test/                        api, privacy, security, parity tests
├── migrations/                      0001_*.sql ... 0016_*.sql (section 4.1), checksums.json
├── docker/
│   ├── compose.yml                  web, worker, postgres, caddy, backup; minio in the dev profile
│   ├── compose.dev.yml              dev overrides (ports, MinIO, bind mounts)
│   ├── web.Dockerfile  worker.Dockerfile  backup.Dockerfile
│   └── Caddyfile
└── scripts/                         repo-level scripts
    ├── load-demo-data.ts            loads makeSeed()/synthetic data into Postgres (refuses in production)
    ├── scale-synthetic.ts           makes 5,000 synthetic products for the EXPLAIN check
    ├── parity-report.ts             human-readable parity diff
    └── restore-drill.sh
```

### 2.2 How the demo moves with minimal churn

- One `git mv` commit moves the demo's files into `apps/demo/` unchanged. Relative imports and the `@/*` path alias
  (`"@/*": ["./*"]` in `tsconfig.json`) keep working because they are relative to the app folder.
- `docs/` and `plans/` stay at the root. They describe the whole repo. Their file references (`lib/rank.ts`) become
  `apps/demo/lib/rank.ts` or `packages/core/src/rank.ts`; a docs-only commit fixes them after the code moves.
- Two smoke tests read files by path (D31 reads `docs/docs/04-ranking-and-gate.md` and `app/admin/ops/page.tsx`).
  Their paths are updated in the same commit as the move, so `test:logic` stays green.
- The demo test scripts (`smoke.ts`, `golden.ts`, `ranking-eval.ts` and the case files) stay in `apps/demo/scripts`.
  They import from `@wfk/core` once the logic moves. Reason: they also exercise demo-only code (the store's caps, the
  Admin `moveTo`), and moving them would break the path reads above for no gain.
- `apps/demo/lib/*.ts` files that move into core are replaced by one-line re-exports (`export * from "@wfk/core/rank"`)
  for the first commits, so no page import changes. A later commit rewrites the page imports and deletes the shims.
- The root `package.json` keeps the old commands working from the root:
  `"test:logic": "npm -w apps/demo run test:logic"`, and the same for `test:golden`, `test:ranking`, `build`.
- `next dev` writes an `AGENTS.md` block in the app folder it runs in (`AGENTS.md` note at the root). After the move
  it will write `apps/demo/AGENTS.md`. Commit that file with the move so the tree stays clean.

### 2.3 TypeScript and import paths

- `tsconfig.base.json` at the root holds the shared options from today's `tsconfig.json` (`strict`, `target ES2020`,
  `module esnext`, `moduleResolution bundler`, `isolatedModules`, `resolveJsonModule`, `skipLibCheck`).
- `apps/demo/tsconfig.json` and `backend/tsconfig.json` extend it and keep their own `@/*` alias pointing at their own
  folder. Neither app gets an alias into the other.
- `packages/core/package.json` uses an `exports` map that points at TypeScript source:
  `{ ".": "./src/index.ts", "./*": "./src/*.ts" }`. No build step for core. `tsx` (the test runner for the demo
  scripts) and Next.js both compile it.
- Core has no React, no `window`, no `fetch`, no Node built-ins except in `demo-data/` (none today). A test
  (`packages/core/test/purity.test.ts`) fails if any file under `src/` (except `demo-data/`) imports `react`, `next`,
  `node:*`, `pg` or `kysely`.
- `backend` must not import `@wfk/core/demo-data` from runtime code. Only `scripts/load-demo-data.ts`,
  `scripts/scale-synthetic.ts` and tests may. Enforced by `backend/test/imports.test.ts` (scans `backend/app`,
  `backend/src`, `backend/worker` for the string `demo-data`).

### 2.4 How Next.js 16 resolves workspace packages

Checked against the bundled docs for the installed version 16.4.6
(`node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/transpilePackages.md`,
`turbopack.md`, `output.md`):

- "Turbopack transpiles workspace packages (npm, pnpm, or Yarn workspaces) in your monorepo automatically" under both
  routers, and webpack does the same for the App Router. So `@wfk/core` as raw TypeScript needs no
  `transpilePackages` entry. If a build ever fails to compile it, add `transpilePackages: ["@wfk/core"]` (allowed,
  never together with `serverExternalPackages` for the same package).
- Turbopack finds the project root by looking for a lockfile. With npm workspaces the only `package-lock.json` is at
  the repo root, so the root is detected without `turbopack.root`. The parent folder
  `/Users/.../WhatsForKidsDemo` holds no lockfile today, so it will not be picked by mistake. Do not leave a stray
  `apps/demo/package-lock.json` behind.
- `backend/next.config.ts` sets `output: "standalone"` for Docker and `outputFileTracingRoot: path.join(__dirname, "..")`,
  because the docs say files outside the app folder are not traced otherwise.

### 2.5 Order of the move (each commit keeps all suites green)

Every commit runs: `npm run test:logic && npm run test:golden && npm run test:ranking && npm -w apps/demo run build`
(not while `next dev` is running). From commit 4 on, also `npm -w @wfk/core test`.

| # | Commit | Check besides the suites |
| --- | --- | --- |
| 1 | `git mv` demo into `apps/demo`; add root `package.json` with workspaces; delete the app lockfile; `npm install` at the root; fix the two path reads in `smoke.ts`; commit `apps/demo/AGENTS.md` | Vercel preview deploy of this branch with Root Directory `apps/demo` loads `/`, `/p/p-rainbow-stacker`, `/admin` |
| 2 | Create `packages/core` (package.json, tsconfig, empty `index.ts`); add `tsconfig.base.json` | `npm ls @wfk/core` shows the workspace link |
| 3 | Move `types.ts`, `lexicon.ts`, `parser.ts` to core; shims in `apps/demo/lib` | `test:golden` result unchanged (245/246) |
| 4 | Move `gate.ts`, `rank.ts`, `chat.ts`, `csv.ts`, `wishlist.ts`; shims | `test:ranking` report identical to commit 3 except timings (diff the saved output) |
| 5 | Move `seed.ts`, `synthetic.ts`, `fixtures.ts` to `core/src/demo-data/`; split `scraper.ts` (pure `runAdapter`, `regression` to core; `scrapeUrl`, `addProductFromFixture`, `refreshBrand`, `approveDiff` stay in the demo); `admin.ts` stays in the demo | same |
| 6 | Add `Clock` (section 3.4), thread it through `gate.ts`, `rank.ts`, `chat.ts`. Demo clock = system time + `ops.clockOffsetDays`, time zone UTC, so behaviour is unchanged | `test:ranking` report identical |
| 7 | Add `CatalogueSnapshot` and `snapshotFromData`; `search`, `certSearch`, `runTurn` take a snapshot plus `TurnContext`; demo shims keep the old `(d: Data, ...)` signatures | `test:ranking` report identical |
| 8 | Tie-break by ordinal string compare instead of `localeCompare` (section 5.3) | `test:ranking` report identical; if not, stop and report which cases moved |
| 9 | Rewrite page imports to `@wfk/core/*`, delete shims; update doc file paths | all suites |

Vercel: change the project's Root Directory to `apps/demo` before merging commit 1 to `main` (`main` is what is
deployed). Keep "Include files outside the root directory" on, since `@wfk/core` lives outside it. The demo has no
environment variables except the optional `ANTHROPIC_API_KEY` and `PARSER_MODEL_ENABLED`; they do not change.

---

## 3. `packages/core` extraction

### 3.1 File by file

| File | Decision | Why |
| --- | --- | --- |
| `lib/types.ts` | Moves. Adds `RankProduct` (the fields ranking reads) and `ProductPage` types | Vocabulary and slot types are the contract between parser, catalogue and API. |
| `lib/lexicon.ts` | Moves | Pure word lists used only by the parser. |
| `lib/parser.ts` | Moves | Pure. `MODEL_SLOT_SCHEMA`, `validateModelSlots`, `mergeModelBelowRules` are used by the backend model call. `llmCost` gains a rate argument (finding F27). |
| `lib/gate.ts` | Moves, then changes: `nowOf`/`todayOf` take a `Clock`; claim regexes move to `claims.ts`; `publishGate`, `visibility` keep the `Data` signature | The demo still needs gate and visibility in TypeScript. Production uses the SQL functions; a test keeps them equal (section 5.5). |
| `lib/rank.ts` | Moves, then changes: `search`, `certSearch` read a `CatalogueSnapshot`; tie-break becomes ordinal; `countImpressions`, `exposure` stay `Data`-based (demo admin only) | Same ranking code runs in both apps. |
| `lib/chat.ts` | Moves, then changes: `runTurn(ctx, snap, prev, ev, clock)`; `planTextTurn(ctx, prev, raw)` | The turn logic is the product. One copy. |
| `lib/csv.ts` | Moves. `parseSalesCsv` changes to take lookups instead of `Data`. Adds `validateProductRows` | Both the demo CSV page and the worker import job use it. |
| `lib/wishlist.ts` | Moves (demo still uses it). Production wishlists (M3) use random `share_code` instead (finding F8) | Keeps the demo working; the production design differs. |
| `lib/seed.ts`, `lib/synthetic.ts`, `lib/fixtures.ts` | Move to `core/src/demo-data/` | The parity test and the staging loader need the same data the demo uses. Runtime backend code may not import them (section 2.3). |
| `lib/scraper.ts` | Splits: adapters and `regression` to `core/src/scraper/adapters.ts`; `Data`-mutating functions stay in the demo | The M4 worker scraper reuses the adapters and fixtures. |
| `lib/admin.ts` | Stays in the demo | `moveTo`, `recordSpend`, `chatMetrics` mutate or scan `Data`. Production does these in SQL (trigger, `llm_usage`, metrics views). |
| `lib/store.tsx` | Stays in the demo | Browser state and `localStorage`. |

### 3.2 The key design problem and the chosen answer

Today `search(d, slots, shown)`, `visibility(d, p)` and `runTurn(d, chat, ev)` read one in-memory `Data` object.
Production data is in Postgres. Three ways to bridge this:

1. Make core async and call the database for each filter step. Every core function and every demo caller becomes
   `async`; the three demo suites need rewriting. Rejected: high churn, and the logic would read differently in each app.
2. Push all filtering into SQL and run only scoring in core. The relax options and the budget step need the
   candidate set with one filter removed, which means up to 5 queries per turn, and the funnel counts would come
   from different code in each app. Rejected for M1.
3. **Chosen: a catalogue snapshot.** SQL decides which products are visible (the rule that matters, section 5.5).
   The backend loads the visible catalogue for one catalogue version and one day into memory (`CatalogueSnapshot`).
   Core runs the cheap filters (age band, budget, category, personalisable), scoring, diversity, sponsored slot,
   reason pick, relax options and the budget step, all synchronously, exactly as today. The demo builds the same
   snapshot from `Data` with `snapshotFromData`.

Why this is safe at this scale:

- The visible catalogue is at most a few thousand rows. At 5,000 products with about 10 fields, 2 to 3 interests,
  3+ reason lines and a few evidence rows each, the snapshot is about 5 to 10 MB in memory. This is checked in the
  EXPLAIN task (section 4.6).
- It is rebuilt only when `catalogue_state.version` changes or the IST day changes. Each turn reads the version with one
  primary-key lookup (`SELECT version FROM catalogue_state`), cached for 2 seconds.
- Search becomes pure over the snapshot, so the parity test compares one code path fed by two loaders.

This differs from `02-database.md` ("filters first, scoring in app code"): visibility stays in SQL, but age, budget,
category and personalisable filters move to core. It is listed as planner decision PD2 and open question Q2. If the
catalogue ever grows past about 50,000 visible products, `PgCatalogueReader` can switch to loading one age band at a
time behind the same interface.

### 3.3 What stays in SQL and what runs in core

| Rule | Where | Why |
| --- | --- | --- |
| Publish gate (11 checks) | SQL `publish_gate_at()` + `BEFORE UPDATE OF status` trigger | Cannot be bypassed by any app code, admin screen or script. |
| Visibility (published, photo, authorisation, stale, route, evidence) | SQL `product_visible_at(at)` | Same predicates as the gate, in the same file (D28). Parents only see what this returns. |
| Current evidence | SQL `evidence_current_at(at)` | "What we checked" and cert answers read only this. |
| Slot storage check | SQL `slots_are_coded()` CHECK | Last line of defence against raw text. |
| Synthetic-data block | SQL trigger + app startup check | Section 4.7. |
| Nightly suspension | SQL `sweep_catalogue_at(at)`, called by the worker | Persists what the view already hides. |
| Age/budget/category/personalisable filters, scoring, diversity, backfill, sponsored slot, reason pick, relax options, budget step, cert search over the snapshot | Core | Needs the whole candidate set at once; must be identical in the demo. |
| Parsing, model merge, reply templates, pill groups | Core | Pure functions of text and slots. |
| Caps (turns, taps, device-day, spend) | Backend over Postgres rows | Counters must survive restarts and cannot be trusted to the client. |

### 3.4 Interfaces (TypeScript signatures)

```ts
// packages/core/src/clock.ts
export interface Clock {
  now(): Date;
}
/** Calendar day (YYYY-MM-DD) of an instant in a time zone. Demo: "UTC" (unchanged behaviour). Backend: "Asia/Kolkata". */
export function dayOf(instant: Date, timeZone: string): string;
export const systemClock: Clock = { now: () => new Date() };
export const fixedClock = (iso: string): Clock => ({ now: () => new Date(iso) });
export const offsetClock = (base: Clock, days: number): Clock => ({ now: () => new Date(base.now().getTime() + days * 86_400_000) });
```

```ts
// packages/core/src/ports.ts
import type { Band, BudgetCap, ReasonLine, RouteKind, Slots, ClaimType } from "./types";

/** The fields ranking reads. The demo's Product satisfies this structurally. Prices are rupees (PD5). */
export interface RankProduct {
  id: string;
  brandId: string;
  category: string;
  ageMin: number; // months
  ageMax: number; // months
  price: number;  // rupees; the Postgres reader divides price_paise by 100
  interests: string[];
  giftable: boolean;
  boost: number;
  personalisation?: string;
  sponsored?: { until: string }; // YYYY-MM-DD
}
export interface EvidenceLine {
  id: string;
  productId: string;
  type: ClaimType;
  claimText: string;
  issuedOn: string;
  expiresOn: string | null;
}
/** Everything a chat turn needs, for one catalogue version and one day. Visible products only. */
export interface CatalogueSnapshot {
  version: number;
  today: string; // YYYY-MM-DD in the deployment's time zone
  products: readonly RankProduct[];               // already visible at `today`
  byId: ReadonlyMap<string, RankProduct>;
  cards: ReadonlyMap<string, CardSummary>;         // what a result card shows
  reasons: ReadonlyMap<string, readonly ReasonLine[]>;    // approved reason lines per product
  evidence: ReadonlyMap<string, readonly EvidenceLine[]>; // current evidence per product (cert answers)
}
export interface CardSummary {
  id: string;
  name: string;
  brandName: string;
  price: number;
  priceAsOf: string;
  photoUrl: string | null; // demo: emoji/colour card instead
  personalisable: boolean;
}

/** Backend: loads from product_visible_at($at) etc. Demo: snapshotFromData(d, clock). */
export interface CatalogueReader {
  currentVersion(): Promise<number>;
  snapshot(at: Date): Promise<CatalogueSnapshot>;
}

/** Product page data. Returns null when the product is not visible at `at` (the API answers 404). */
export interface ProductReader {
  page(id: string, at: Date): Promise<ProductPage | null>;
}
export interface ProductPage {
  id: string;
  name: string;
  brandName: string;
  price: number;
  priceAsOf: string;
  photoUrl: string | null;
  ageMin: number;
  ageMax: number;
  category: string;
  material?: string;     // omitted when empty: thin products hide the row
  pieces?: string;
  cleaning?: string;
  availabilityNote?: string;
  shortDescription: string;
  personalisationNote?: string;
  profile: { intro: string; points: { title: string; body: string }[]; playIdeas: { title: string; prompt: string }[];
             playSource: "product" | "type"; whyPicked: string; sourceLabels: Record<string, string> };
  whatWeChecked: EvidenceLine[]; // from evidence_current_at only. "No record, no line."
  route: { kind: RouteKind; disclosure: string };
}

/** Per-request facts the turn needs. No Data object. */
export interface TurnContext {
  signedIn: boolean;
  settings: ServeSettings;
  childProfiles: readonly { id: string; label: string; ageBand: Band; interests: string[] }[]; // [] while the flag is off
  model: "off" | "simulated" | "real"; // "off" = kill switch or cap reached
  timeZone: string;
}
export interface ServeSettings {
  limitSpecific: number;
  limitVague: number;
  guestChatCap: number;
  userChatCap: number;
  guestDailyCap: number;
  sponsoredOn: boolean;
}

/** Chat state the server needs. The transcript never reaches the server. */
export interface ChatState {
  slots: Slots;
  shown: string[];
  typed: number;    // from the chat row, not from the client
  pillTaps: number; // from the chat row
}

// ---- backend-only ports (implemented over Postgres; the demo keeps its store) ----
export interface CapStore {
  openChat(sessionId: string, chatId: string | null): Promise<{ chatId: string; typed: number; taps: number }>;
  countTurn(chatId: string, kind: "typed" | "tap", taps: number): Promise<void>;
  guestTypedToday(deviceHash: string, day: string): Promise<number>;
  countGuestTyped(deviceHash: string, day: string): Promise<void>;
}
export interface SpendStore {
  state(day: string): Promise<{ dayPaise: number; monthPaise: number; dayCapPaise: number; monthCapPaise: number; disabled: boolean }>;
  /** Adds usage atomically; returns new alerts (50/80/100%); sets llm_disabled at 100%. */
  add(day: string, tokensIn: number, tokensOut: number, costPaise: number): Promise<{ alerts: { scope: "day" | "month"; pct: 50 | 80 | 100 }[] }>;
}
export interface EventSink {
  impressions(day: string, productIds: string[]): Promise<void>;
  redirect(e: { productId: string; routeId: string; position: number | null; sessionId: string | null; chatId: string | null;
                source: "chat" | "wishlist"; sponsored: boolean; slots: Slots }): Promise<void>;
  history(userId: string, slots: Slots, productIds: string[]): Promise<void>; // M3; never a child profile id
}
/** The model behind the parser. Only ever returns ModelEvent (slots JSON or a failure). */
export interface SlotModel {
  parse(message: string, slots: Slots, signal: AbortSignal): Promise<import("./chat").ModelEvent>;
}
```

```ts
// packages/core/src/rank.ts (after commit 7)
export function search(snap: CatalogueSnapshot, slots: Slots, shown: string[], settings: Pick<ServeSettings, "limitSpecific" | "limitVague" | "sponsoredOn">, weights?: RankWeights): SearchResult;
export function certSearch(snap: CatalogueSnapshot, slots: Slots, token: string): { safety: boolean; matches: { product: RankProduct; evidence: string }[] };

// packages/core/src/chat.ts (after commit 7)
export function planTextTurn(ctx: TurnContext, prev: ChatState, raw: string, deviceCapped: boolean): { text: string; callModel: boolean; why: string };
export function runTurn(ctx: TurnContext, snap: CatalogueSnapshot, prev: Chat, ev: TurnEvent, clock: Clock): TurnOut;

// packages/core/src/snapshot.ts
export function snapshotFromData(d: Data, clock: Clock, timeZone?: string): CatalogueSnapshot; // filters with visibility(d, p, clock)

// apps/demo/lib/rank.ts and chat.ts keep the old signatures as thin wrappers:
// search(d, slots, shown, weights) => core.search(snapshotFromData(d, demoClock(d)), slots, shown, settingsOf(d.ops), weights)
```

Notes on the signatures:

- `Chat` keeps `msgs` for the demo. The backend builds a `Chat` with `msgs: []` from `ChatState`, runs the turn, and
  returns only the new bot message. `runTurn` never reads earlier messages (checked in `lib/chat.ts`: it only copies
  `prev.msgs`).
- `TurnInfo.input` holds the raw text for the demo Inspector. The backend never serialises `TurnInfo`; the response
  mapper in `backend/src/turn/respond.ts` copies an allowlist of fields (section 6.2), and a privacy test checks it.
- `snapshotFromData` is not memoised: demo tests change `Data` in place without bumping the version (for example the
  F1 photo tests), so a memo would go stale.
- The rank cache in core stays keyed `v<version>:<today>:<slotKey>`, with `today` from the snapshot.

---

## 4. Database

### 4.1 Migration files

Tool: `node-pg-migrate` with SQL files (each file has `-- Up Migration` and `-- Down Migration` sections; confirm the
installed version supports SQL files at task T05, otherwise use plain `psql`-applied files with a tiny runner).
Kysely is used only for typed queries; it never creates schema. Every file is in `migrations/`. Applied files are
never edited: `migrations/checksums.json` holds a SHA-256 per file and `test:schema` fails on a mismatch.

| File | Up | Down |
| --- | --- | --- |
| `0001_enums.sql` | The 12 enums from `schema.sql` section 0 | `DROP TYPE` each |
| `0002_vocabulary.sql` | `age_band`, `budget_cap`, `category`, `interest_tag`, `occasion`; `slots_are_coded()` strengthened (section 4.8) | drop tables and function |
| `0003_vocabulary_seed.sql` | The seed `INSERT`s from `schema.sql` section 11, unchanged: 5 bands, 4 caps, 10 categories, 10 interests, 3 occasions | `DELETE` those slugs |
| `0004_environment.sql` | NEW `deployment_env` (singleton: `env text CHECK (env IN ('dev','ci','staging','production'))`), trigger that forbids changing it once it is `production`; NEW `feature_flag (key text PK, on boolean)` with `child_profiles = false`; NEW `app_today(at timestamptz) RETURNS date` = `(at AT TIME ZONE 'Asia/Kolkata')::date` | drop |
| `0005_users_assets_consent.sql` | `app_user`, `asset`, `consent_record` | drop |
| `0006_catalogue.sql` | `brand`, `brand_authorisation`, `product`, `product_interest`, `product_occasion`, `product_status_log`, `product_age_band` view; indexes from `schema.sql` plus NEW `brand_authorisation (brand_id, expires_on)`; NEW columns `brand.synthetic`, `product.synthetic` (`boolean NOT NULL DEFAULT false`) and `product.legacy_ref text UNIQUE` (demo id, set only by the demo-data loader) | drop |
| `0007_synthetic_guard.sql` | Guard function and triggers (section 4.7) | drop triggers and function |
| `0008_editorial_evidence.sql` | `editorial_profile`, `editorial_profile_current` view, `reason_line`, `evidence` | drop |
| `0009_commercial.sql` | `purchase_route` and its partial unique index | drop |
| `0010_parent_data.sql` | `child_profile`, `child_profile_interest`, `wishlist`, `wishlist_item`, `saved_item`, `history_entry`, `deletion_request`; NEW trigger rejecting `child_profile` inserts while `feature_flag.child_profiles` is off | drop |
| `0011_sessions_events_spend.sql` | `session`, `chat` (NEW columns `typed_count`, `tap_count`), `guest_device_day`, `redirect_event` (NEW index `(chat_id)`), `product_impression_day`, `brand_sales_report`, `llm_usage`, `spend_alert`, `ops_setting` + default row | drop |
| `0012_scraper.sql` | `scrape_site`, `scrape_fixture`, `scrape_run`, `scrape_snapshot`, `scrape_diff` | drop |
| `0013_catalogue_state.sql` | `audit_log`, `catalogue_state`, `bump_catalogue_version()`; bump triggers on `product`, `evidence`, `purchase_route`, `reason_line` (as today) **and** `brand`, `brand_authorisation`, `editorial_profile`, `product_interest`, `product_occasion`, `asset`, `ops_setting` (finding F7); NEW `cdn_purge_outbox (id bigserial, product_id uuid, reason text, at timestamptz)` filled by an `AFTER` row trigger on `product` status/price/photo changes and on `evidence`, `purchase_route` changes | drop |
| `0014_rules_v1.sql` | Clock-parameterised rule functions (section 4.5): `evidence_current_at`, `asserted_claims`, `missing_evidence_at`, `publish_gate_at`, `product_visible_at`, `sweep_catalogue_at`; wrappers `evidence_current` (view), `missing_evidence(pid)`, `publish_gate(pid)`, `product_visible` (view), `sweep_catalogue()`; `enforce_publish_gate()` trigger | drop wrappers, then functions |
| `0015_import_run.sql` | NEW `import_run (id uuid, kind text CHECK (kind IN ('products','sales')), file_key text, status text, rows_ok int, errors jsonb, created_by uuid, created_at, finished_at)` | drop |
| `0016_metrics.sql` | Views `metrics_daily` and `metrics_product` (section 7.3) | drop |

pg-boss creates its own `pgboss` schema when the worker starts; it is not a migration.

`docs/docs/schema.sql` stays as the design reference until migration `0016` lands. Then it is replaced by a
generated dump (`npm run db:dump-schema` = `pg_dump --schema-only --no-owner`), and CI fails if the committed file
differs from a fresh dump (PD13).

### 4.2 Vocabulary seeding

Only `0003_vocabulary_seed.sql` seeds vocabulary. It inserts exactly the rows in `schema.sql` today, which match
`lib/types.ts`. No new values are added. A test (`test/schema/vocabulary.test.ts`) compares the table contents with
`BANDS`, `BAND_MONTHS`, `BUDGETS`, `CATEGORIES`, `INTERESTS` and the `Occasion` type from core, so the two cannot drift.
`ops_setting` gets its single default row in `0011`.

### 4.3 What runs in tests

- `test:schema` (Vitest, `backend/test/schema/*.test.ts`), against a fresh database per test file
  (`CREATE DATABASE wfk_test_<random> TEMPLATE wfk_template`, where the template was migrated once per run):
  1. Every check from `docs/scripts/schema-check.mjs`, rewritten as assertions that fail the run (today the script
     prints `BAD` and still exits 0; finding F10): gate blocks publish before content, gate blocks publish without
     evidence, publish passes with evidence, visible count 1, overlapped bands are `0-2` and `3-5`, expiring safety
     evidence hides the product, sweep suspends it with a reason, status after sweep is `suspended`, catalogue
     version bumped, raw-text slot key rejected, coded slots accepted, suspended without reason rejected, second
     active route rejected.
  2. New: each of the 11 gate checks fails alone (one product per failing check).
  3. New: `slots_are_coded` rejects free text in every value position (section 4.8), accepts every vocabulary value.
  4. New: every bump trigger bumps the version (one insert/update per listed table).
  5. New: the outbox gets a row on publish, unpublish, price change, photo change, evidence change, route change.
  6. New: synthetic guard (section 4.7).
  7. New: child profile insert rejected while the flag is off.
  8. New: clock functions at a fixed instant give the same answer as the wrapper views would at that instant.
  9. New: no table other than `child_profile_interest` has a foreign key to `child_profile`
     (`information_schema.referential_constraints` query); no column named like `%text%`, `%message%`, `%raw%`
     exists in `session`, `chat`, `redirect_event`, `history_entry`, `product_impression_day`.
  10. New: migrate up, down to zero, up again; `pg_dump --schema-only` before and after are identical.
  11. New: `migrations/checksums.json` matches the files.
- Unit tests in core never touch a database.

### 4.4 Rollbacks and versioning of views and functions

- Each migration has a down section. Down sections are tested by item 10 above.
- Rule functions are versioned by migration, never edited in place: a change to visibility is a new file
  `00NN_rules_v2.sql` that uses `CREATE OR REPLACE FUNCTION`. Its down section restores the previous body, copied in
  full. Views that change their column list are dropped and recreated in the same file.
- The `_at` functions return `SETOF product` (not `SELECT p.*` views), so adding a column to `product` does not need a
  view rebuild. The wrapper views (`product_visible`) are recreated by any migration that adds a `product` column,
  because a view's `*` is frozen at creation (finding F15).
- Deploy order: migrations run in a one-shot `migrate` container before the new web and worker containers start.
  Production rollback = redeploy the previous image; run a down migration only if the release notes say the change
  is not backward compatible. Every migration in M1 is additive, so the previous image keeps working.

### 4.5 Clock-parameterised rules

All rules that use `current_date` or `now()` get an `_at(at timestamptz)` form. "Today" is `app_today(at)`, the IST
calendar day (PD3, open question Q3).

```sql
CREATE FUNCTION evidence_current_at(at timestamptz) RETURNS SETOF evidence LANGUAGE sql STABLE AS $$
  SELECT * FROM evidence WHERE status = 'approved' AND (expires_on IS NULL OR expires_on >= app_today(at)) $$;

CREATE FUNCTION product_visible_at(at timestamptz) RETURNS SETOF product LANGUAGE sql STABLE AS $$
  SELECT p.* FROM product p
  WHERE p.status = 'published'
    AND p.photo_asset_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at))
    AND app_today(at) - app_today(p.last_checked_at) <= 30            -- date-based, matches the demo (PD4)
    AND EXISTS (SELECT 1 FROM purchase_route r WHERE r.product_id = p.id AND r.status = 'active')
    AND cardinality(missing_evidence_at(p.id, at)) = 0 $$;

CREATE VIEW product_visible AS SELECT * FROM product_visible_at(now());
```

`publish_gate_at(pid, at)`, `missing_evidence_at(pid, at)` and `sweep_catalogue_at(at)` follow the same pattern;
`publish_gate(pid)`, `missing_evidence(pid)`, `sweep_catalogue()` call them with `now()`. The trigger uses `now()`.
The backend passes `clock.now()` explicitly to the `_at` functions; in production that is the system clock. Tests
pass a fixed instant. No test reads real time.

Staleness changes from "`last_checked_at >= now() - 30 days`" to "at most 30 IST calendar days since the day it was
last checked". This matches the demo (`daysBetween(lastCheckedAt, today) > STALE_DAYS`, both dates) and makes the
snapshot valid for a whole day (finding F5).

`asserted_claims(pid)` keeps reading `editorial_profile_current` (latest approved version). Its regexes are rewritten
to test each text field separately (`OR` of per-field matches) so a match cannot span two fields, and the
developmental pattern gets its closing `\y` (finding F4). The patterns are defined once in
`packages/core/src/claims.ts` as strings; `test:schema` reads the function body with `pg_get_functiondef` and fails
unless both patterns appear in it verbatim (after the `\b` to `\y` translation that `claims.ts` also exports).

### 4.6 Indexes for the search hot path, and the EXPLAIN acceptance step

The snapshot query (in `backend/src/readers/catalogue.ts`):

```sql
SELECT p.id, p.brand_id, b.name AS brand_name, p.name, p.price_paise, p.price_as_of, p.category_slug,
       p.age_min_months, p.age_max_months, p.giftable, p.curator_boost, p.personalisation_note,
       p.sponsored_until, p.photo_asset_id,
       COALESCE(array_agg(pi.interest_slug ORDER BY pi.interest_slug) FILTER (WHERE pi.interest_slug IS NOT NULL), '{}') AS interests
FROM product_visible_at($1) p
JOIN brand b ON b.id = p.brand_id
LEFT JOIN product_interest pi ON pi.product_id = p.id
GROUP BY p.id, p.brand_id, b.name, p.name, p.price_paise, p.price_as_of, p.category_slug, p.age_min_months,
         p.age_max_months, p.giftable, p.curator_boost, p.personalisation_note, p.sponsored_until, p.photo_asset_id;
```

plus two follow-up queries for the same ids: approved reason lines (`reason_line_by_product` partial index) and
`evidence_current_at($1)` rows (`evidence_by_product`).

Indexes relied on: `product_status_idx`, `brand_authorisation (brand_id, expires_on)` (new), the partial unique index
on active routes, `evidence_by_product`, `product_interest` primary key, `reason_line_by_product`,
`editorial_profile (product_id, version)` unique. `product_search_idx` stays for ad-hoc and admin queries.

Acceptance step (task T09):

1. `npx tsx scripts/scale-synthetic.ts --count 5000` builds 5,000 products by repeating the synthetic generator with
   new ids and the same rules, and loads them into a scratch database.
2. Run the snapshot query with `EXPLAIN (ANALYZE, BUFFERS)` at a fixed instant. Save the output to
   `docs/perf/snapshot-5000.txt`.
3. Pass if the three queries together take 500 ms or less on the CI runner, and no sequential scan of `evidence` or
   `brand_authorisation` repeats per product row.
4. If it fails, the planned fix is a stored `product.asserted_claims claim_type[]` column kept up to date by triggers on
   `product` and `editorial_profile`, so `missing_evidence_at` stops running regexes per row. That is a new
   `rules_v2` migration and needs its own parity run.

### 4.7 The synthetic-data guard (decision 5)

Three layers. Any one alone blocks synthetic data in production.

1. **Environment row.** `deployment_env.env` is set once per database by `npm run db:init -- --env <name>`.
   A trigger forbids any `UPDATE` or `DELETE` once the value is `production`. Unlike a session setting, no SQL
   session can override it.
2. **Database guard.** `0007_synthetic_guard.sql`:

   ```sql
   CREATE FUNCTION reject_synthetic_in_production() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF (SELECT env FROM deployment_env) = 'production' AND (
          NEW.synthetic
          OR (TG_TABLE_NAME = 'product' AND (NEW.legacy_ref LIKE 'syn-%' OR NEW.source_url ~* '^https?://[^/]*\.(example|test|invalid)(/|:|$)'))
          OR (TG_TABLE_NAME = 'brand'   AND NEW.url ~* '^https?://[^/]*\.(example|test|invalid)(/|:|$)')
        ) THEN
       RAISE EXCEPTION 'synthetic data is not allowed in production' USING ERRCODE = 'P0001';
     END IF;
     RETURN NEW;
   END $$;
   CREATE TRIGGER brand_no_synthetic   BEFORE INSERT OR UPDATE ON brand   FOR EACH ROW EXECUTE FUNCTION reject_synthetic_in_production();
   CREATE TRIGGER product_no_synthetic BEFORE INSERT OR UPDATE ON product FOR EACH ROW EXECUTE FUNCTION reject_synthetic_in_production();
   ```

   Evidence, profiles, reasons, routes and interests all need a `product` row by foreign key, so blocking the product
   blocks them. The host check catches synthetic rows that lost their flag, for example a staging CSV export
   re-imported into production (every synthetic brand host ends in `.example`, see `SYNTHETIC_BRANDS` in
   `lib/seed.ts`).
3. **App-level startup check** (`backend/src/config.ts`, run by web, worker and every CLI before doing anything):
   - `WFK_ENV` (environment variable) must equal `deployment_env.env`, or the process exits with code 1. This stops a
     staging app from pointing at the production database and the other way round.
   - When `WFK_ENV=production`: `SELECT count(*) FROM product WHERE synthetic OR legacy_ref LIKE 'syn-%'` and the same
     for `brand` must be 0, or the process exits with code 1.
   - `scripts/load-demo-data.ts` and `scripts/scale-synthetic.ts` refuse to run when either value is `production`.

**Staging flag:** staging databases are created with `--env staging`. The backend shows a fixed "STAGING: test data"
banner in every page and adds `X-WFK-Env: staging` to every response, so nobody mistakes staging for production.

**Test proving the block** (`backend/test/schema/synthetic-guard.test.ts`):

1. Fresh database set to `production`. Insert a brand with `synthetic = true`: fails with `P0001`.
2. Insert a normal brand, then a product with `synthetic = true`: fails. With `legacy_ref = 'syn-001'`: fails. With
   `source_url = 'https://alder-test.example/x'`: fails.
3. Insert a non-synthetic brand and product with real-looking hosts: succeeds.
4. `UPDATE deployment_env SET env = 'staging'`: fails. `DELETE FROM deployment_env`: fails.
5. Same inserts on a `staging` database: succeed.
6. Run `scripts/load-demo-data.ts` against the production database: exits 1 before writing (row count unchanged).
7. Start the backend with `WFK_ENV=production` against a `staging` database: exits 1. Against a production
   database that contains a synthetic row inserted while the trigger was disabled by a superuser: exits 1.
8. Mutation check: the test file also runs once with the trigger dropped and asserts that step 1 then succeeds, so
   the test cannot pass by accident.

### 4.8 Strengthening `slots_are_coded()` (hard constraint 1)

Today it checks the keys and the total size, not the values. `{"category": "my daughter Aisha ..."}` passes if it is
under 1 KB (finding F2). The new version (still `IMMUTABLE`, so it can stay a CHECK) also requires:

- `age` is one of the 5 band slugs; `budget` is one of 500, 1000, 2000, 5000 as a JSON number;
- `category` matches `^[a-z_]{1,32}$`; `interests` is an array of at most 2 strings each matching `^[a-z_]{1,32}$`;
- `recipient` is `own` or `gift`; `occasion` is `birthday`, `festival` or `return_gift`;
- `gender` and `personalisable` checked as today; total size under 256 bytes.

A CHECK cannot read lookup tables, so slugs are checked by shape here and by membership in the app
(`validateSlots` in `packages/core/src/validate.ts`, which reads the vocabulary from core). Free text cannot fit the
slug shape (no spaces, no capitals, at most 32 characters).

### 4.9 Differences between the demo's `Data` and `schema.sql` that need a decision

| # | Difference | Demo | `schema.sql` | Plan |
| --- | --- | --- | --- | --- |
| 1 | Money | rupees (`price`, `amountRs`, `llmCostRs`) | paise (`price_paise`, `amount_paise`, `cost_paise`) | DB stays paise. Core stays rupees. Readers divide by 100, writers multiply and round (PD5). CSV `price_inr` allows up to 2 decimals. |
| 2 | `Product.live` | fake brand page values | not stored | Demo-only. Not loaded. |
| 3 | `Product.emoji`, `Product.color` | card art | not stored | Demo-only. Cards use `photoUrl`. |
| 4 | `Product.photo` (URL) | string | `photo_asset_id` → `asset` | Loader creates an `asset` row per demo photo with a fake `storage_key`. |
| 5 | `ScrapeRun.lines` | free text | `status`, `fields_found`, `error` | Production keeps no free text log. `error` holds a short code plus message written by our code, never scraped text (M4). |
| 6 | Gate checks | 10 | 11 (adds `category`) | Keep 11 in SQL. Parity compares the 10 shared keys and checks `category` separately (demo products always have one). Brief's "9 vs 8" is out of date (finding F1). |
| 7 | Hidden or suspended | hidden on read (reversible time travel) | hidden on read by `product_visible` **and** suspended by the nightly sweep | Keep both. Parity compares on-read visibility only. The sweep is tested separately. |
| 8 | Brand authorisation | one inline object | history table | Loader writes one row. "Current" = any row with `expires_on >= today`. |
| 9 | Profile | one per product, `state` | versioned rows; latest approved renders | Loader writes version 1. Claim lint reads latest approved in SQL; demo reads the current profile whatever its state (finding F3, PD8). |
| 10 | `ReasonLine.approved` | boolean | `approved_at IS NOT NULL` | Loader sets `approved_at` and a synthetic approver user. |
| 11 | `Evidence.approver`, `docName` | strings | `approver_id`, `document_asset_id` | Loader creates one approver `app_user` and one asset per document. |
| 12 | `RedirectEvent.routeKind` | kind | `purchase_route_id` | Production stores the route id; kind comes by join. |
| 13 | Sponsored | `Product.sponsored.until` | `product.sponsored_until` and `purchase_route.sponsored` ("reserved; out of scope") | Use `product.sponsored_until`. Drop `purchase_route.sponsored` in `0009` (finding F9). Default of `ops_setting.sponsored_on` is open question Q4. |
| 14 | Ops settings | `ops` object | `ops_setting` | `clockOffsetDays`, `breakAdapter`, `parserModel`, `annotate`, `inspector` are demo-only. Caps map 1:1, rupees to paise. Pill-tap cap (40, hard-coded in `chat.ts`) gets a column `pill_tap_cap smallint DEFAULT 40`. |
| 15 | Chat counts | `ChatSession.turns`; `Chat.typed`, `Chat.pillTaps` | `chat.turn_count` | Add `typed_count`, `tap_count`. `turn_count` = all turns. |
| 16 | Impressions | one running map | `product_impression_day` | Per IST day. |
| 17 | Wishlists | share code encodes product ids (`encodeWishlist`) | random `share_code`, items in a table | Production follows the schema (M3). Demo unchanged (finding F8). |
| 18 | Ids | readable strings (`p-dino-puzzle`, `syn-001`) | uuid | `product.legacy_ref` keeps the demo id for loaded demo data only. |
| 19 | Dates | ISO strings, UTC day | `date`/`timestamptz`, `current_date` | IST day via `app_today()` (PD3). |
| 20 | `StatusLog.actor` | free string | `actor_id` uuid | Loader uses NULL plus the synthetic user. |
| 21 | Deletion request | `{ at, note }` with free text | no note column | Production keeps no note (good). |
| 22 | Brand sales report | `productId` is our id | `product_id` uuid | Brands do not know our ids. Open question Q5. |
| 23 | Sweep log | n/a | sweep writes the suspension reason into `product_status_log.skipped_reason` | Add `reason text` to `product_status_log`; keep `skipped_reason` for stage skips (finding F28). |

### 4.10 Schema test plan built on `docs/scripts/schema-check.mjs`

`docs/scripts/schema-check.mjs` exists on this branch. It loads `schema.sql` into PGlite and prints 17 checks. The
plan keeps it as a quick no-Docker check for the design file until `schema.sql` becomes a generated dump, and ports
every check to `test:schema` as an assertion (section 4.3, item 1). Item numbers 2 to 11 in section 4.3 extend it to
the new tables, columns, triggers and guards.

---

## 5. Parity testing

The goal: prove that the backend, reading Postgres, gives the same chat and search answers as the demo for the same
data, the same queries and the same instant.

### 5.1 What is compared, and why this is enough

Because core is one copy (section 3), scoring, diversity, sponsored slot and reason pick cannot drift by themselves.
What can drift is what each side feeds into core:

- the set of visible products (SQL `product_visible_at` vs TS `visibility`),
- the fields of each product (paise conversion, interests, sponsored date, personalisation),
- approved reason lines and current evidence,
- the day (time zone) and the tie-break order.

So the test runs the same core functions on two snapshots, one from `snapshotFromData(d, clock)` and one from
`PgCatalogueReader.snapshot(at)`, and compares their outputs. It also compares the gate and visibility results for
every product directly (section 5.5), so a SQL rule that differs is caught even when no ranking case touches that
product.

### 5.2 Fixed instant and offsets

- Base instant `T0 = 2026-12-01T06:30:00Z` (12:00 IST). At this instant the UTC day and the IST day are the same, so
  the demo (UTC) and Postgres (IST) agree on "today". The demo data is built with `makeSeed(new Date(T0), { synthetic: true })`.
- Offsets: 0, +10, +26 days. Instant at offset k = `T0 + k × 86,400,000 ms`. Demo side: `offsetClock(fixedClock(T0), k)`.
  Postgres side: the same instant passed as `$1` to the `_at` functions. `now()` is never called on the parity path.
- A guard assertion at the start: `dayOf(instant, "UTC") === dayOf(instant, "Asia/Kolkata")` for all three
  instants; the test stops with a clear message if someone changes `T0` to a value where they differ.

### 5.3 Loading the demo data into Postgres

`scripts/load-demo-data.ts` (also used to fill dev and staging):

1. Refuses if `WFK_ENV` or `deployment_env.env` is `production`.
2. Inserts vocabulary only if missing (it is already seeded by `0003`).
3. **Ids and order.** Sort all demo product ids with an ordinal compare (`a < b ? -1 : a > b ? 1 : 0`). Product at
   position n gets uuid `00000000-0000-4000-8000-` + n as 12 hex digits, zero-padded. Ordinal order of these uuid
   strings equals the ordinal order of the demo ids. Core sorts ties by ordinal compare of `id` (move commit 8), so
   both sides break ties the same way. `legacy_ref` = the demo id. Brands, evidence, reasons get uuids the same way.
4. **Brands and authorisation.** One `brand` row per demo brand (`synthetic = true` for `b-syn-*`), one
   `brand_authorisation` row when the demo has one.
5. **Products.** `price_paise = price × 100`, `last_checked_at` = the demo date at 00:00 IST, `photo_asset_id` = a new
   asset when `photo` is set, `personalisation_note`, `sponsored_until`, `curator_boost`, `giftable`, interests and
   occasions. Products whose brand is not on file (`b-syn-missing`) cannot exist in Postgres (foreign key); they are
   all pre-publish in the demo (D8), so the loader skips them and lists them in its report. The parity comparison
   ignores them because they are never visible on either side.
6. **Profiles, reasons, evidence, routes.** As in table 4.9, rows 9 to 11.
7. **Publishing without a bypass.** The gate trigger runs on every insert or update to `published`, and there is no
   bypass. For each product that is `published` in the demo, the loader:
   1. inserts it as `discovered` with everything the gate needs in a passing state: authorisation `expires_on`
      temporarily `9999-12-31`, a photo asset, evidence without expiry for every asserted claim, a neutral
      `short_description` if the real one asserts a claim with no evidence;
   2. updates `status` to `published` (gate runs and passes);
   3. applies the real values afterwards: real authorisation expiry, photo removed if the demo has none, real evidence
      expiry or removal, real description. This is what really happens to a product after publishing, so the trigger
      is honoured, not skipped.
   Suspended products are inserted as `suspended` with their reason.
8. Writes `ops_setting` from the demo's `ops` (limits, caps, `sponsored_on`).
9. Prints a report: rows per table, skipped products, and which products needed step 7.3.

### 5.4 The test itself

File: `backend/test/parity/search-parity.test.ts`. Command: `npm run test:parity`. Runs in CI against the Postgres
service.

```
for offset in [0, 10, 26]:
  instant   = T0 + offset days
  demoData  = structuredClone(BASE); demoData.ops.clockOffsetDays = 0; llmDisabled = true; parserModel = "simulated"
  demoSnap  = snapshotFromData(demoData, fixedClock(instant), "UTC")
  pgSnap    = await new PgCatalogueReader(db, "Asia/Kolkata").snapshot(instant)
  pgSnapAsDemo = rename ids in pgSnap from uuid to legacy_ref   // compare in demo-id space
  assertSameSnapshot(demoSnap, pgSnapAsDemo)                     // step A
  for c in RANKING_CASES:
    clearRankCache()
    demoOut = runCase(c, demoSnap, ctxFrom(demoData.ops))
    clearRankCache()
    pgOut   = runCase(c, pgSnapAsDemo, ctxFromOpsSetting(db))
    assertSameOutcome(c, offset, demoOut, pgOut)                 // step B
assertGateAndVisibilityParity()                                  // step C, section 5.5
```

`runCase` mirrors `run()` in `scripts/ranking-eval.ts`: slot cases call `search(snap, slots, [], settings)` (boundary
cases with the caps set to 99, as D22); text cases call `runTurn(ctx, snap, initialChat(), { kind: "text", text },
clock)` with the model off, and a second turn for `repeat` cases. The case list is imported from
`apps/demo/scripts/ranking-cases.ts`, not copied. `ranking-cases.ts` builds its case ids from `makeSyntheticProducts(new Date())`;
the parity test passes `T0` instead by calling a new exported `makeRankingCases(base: Date)` (a two-line change in the
cases file that leaves `RANKING_CASES` as `makeRankingCases(new Date())`).

**Step A, snapshot equality.** Same product ids; for each product the same `brandId`, `category`, `ageMin`, `ageMax`,
`price` (exact number), sorted `interests`, `giftable`, `boost`, `personalisation` present or not, `sponsored.until`;
the same approved reason lines (id, tag, interest, text) in the same order (sorted by id on both sides); the same
current evidence (type, claim text, issued, expires).

**Step B, outcome equality.** For each case and offset:

| Field | Comparison |
| --- | --- |
| `ranked[].id` | same ids, same order |
| `ranked[].score`, `ranked[].parts` | equal |
| `ranked[].reason.id`, `.tag`, `.text`, `reasonWhy` | equal |
| `ranked[].sponsored`, `ranked[].backfill` | equal (undefined = false) |
| `relax[]` | same `label`, `patch`, `n`, same order |
| `funnel[]` | same labels and counts |
| `total`, `limit` | equal |
| `key` | equal after replacing the version number with `V` (versions differ between the two stores) |
| text cases: final `slots`, last bot message `text`, `cards`, pill labels, group keys | equal |
| text cases: budget step (the "Nothing under ..." lead) | present on both or neither |
| `repeat` cases: second-turn ranked ids | equal |

**Tolerance: zero differences.** There is no "close enough". A difference fails the run.

**When they differ:**

1. The test writes `parity-report.json` and prints a table: case id, offset, field, position, demo value, Postgres
   value. `npx tsx scripts/parity-report.ts parity-report.json` renders it for a person.
2. Step A failures are listed first, because a different snapshot explains most step B failures.
3. The fix is never to change an expectation. Find which side is wrong: the loader (section 5.3), a SQL rule
   (section 4.5), the reader's mapping (paise, interests, dates) or core. If the SQL is right and the demo is wrong,
   fix core (one copy), then rerun `test:ranking` and the parity test.
4. A difference that comes from a deliberate design difference (for example, finding F3, if a draft profile ever
   appears on a published product) must be removed from the test data, not tolerated, and recorded in
   `plans/synthetic-catalogue-decisions.md` as a new D-number.

### 5.5 Gate and visibility parity (hard constraint 3)

`assertGateAndVisibilityParity()` in the same test file. For every product in the hand-made and synthetic catalogues
(about 227), at each of the three instants:

- `visibility(d, p, clock).visible` equals `p.id IN (SELECT id FROM product_visible_at($1))`;
- for each of the 10 shared gate keys, `publishGate(d, p, clock)[key].ok` equals
  `publish_gate_at(uuid, $1)` row `ok` for the same key;
- `category` from SQL is `true` for every demo product (they always have a category);
- `assertedClaims(p, profile).claims` equals `asserted_claims(uuid)` as a set.

Together with the `claims.ts` pattern check (section 4.5), this keeps the TypeScript copy (used only by the demo)
and the SQL copy (authoritative in production) from diverging. That is how this plan meets "a single source" for
D28: production has exactly one authority (SQL), and any change to it that the demo does not mirror fails CI.

### 5.6 Mutation checks for the parity test itself

The test is only useful if it can fail. Task T10 is done only when each of these deliberate breaks, applied one at a
time on a scratch branch, makes it fail:

1. `product_visible_at` uses `> 30` instead of `<= 30` for staleness.
2. The reader forgets to divide `price_paise` by 100.
3. The loader drops `sponsored_until`.
4. `app_today` uses UTC.
5. Core tie-break reverts to `localeCompare` while uuids are ordinal-ordered.

---

## 6. API design for M1

All routes live in `backend/app`. All run on the Node runtime. JSON responses use `Content-Type: application/json;
charset=utf-8`. Input is validated with a strict schema (zod) before any work; unknown keys are rejected.

### 6.1 Error format

```json
{ "error": { "code": "turn_cap", "message": "You've reached the 5-message limit for guest chats.", "retryAfterS": null } }
```

Codes: `bad_request` (400), `not_found` (404), `turn_cap` (429), `device_cap` (429), `rate_limited` (429, with
`retryAfterS`), `unavailable` (503), `internal` (500). `message` is a fixed template string per code. An error body
never echoes any part of the request.

Note: the chat caps are normal replies inside a 200 response (the demo shows them as bot messages with a sign-in
pill). The 429 codes are for callers that skip the chat flow (scripts, bots).

### 6.2 `POST /api/chat/turn`

Request:

```json
{
  "chatId": "c_8f2k...",                 // null on the first turn; server issues one
  "slots": { "age": "3-5", "interests": ["dinosaurs"] },
  "shown": ["<product uuid>", "..."],    // at most 100; unknown ids are ignored
  "event": { "kind": "text", "text": "under 1000 please", "acts": [{ "t": "budget", "cap": 1000 }] }
}
```

`event` is either `{ kind: "text", text, acts? }` (text at most 2,000 bytes before trimming to 300 characters, as
`cleanText`) or `{ kind: "act", act }` where `act` is one of the `Act` shapes in `chat.ts` except `text`. A `profile`
act is accepted only when the child-profile flag is on and the user is signed in (M3); otherwise 400.

Response (200):

```json
{
  "chatId": "c_8f2k...",
  "slots": { "age": "3-5", "interests": ["dinosaurs"], "budget": 1000 },
  "shown": ["..."],
  "reply": {
    "text": "Here are 3 ideas for ...",
    "cards": [{ "id": "<uuid>", "name": "...", "brandName": "...", "price": 899, "priceAsOf": "2026-11-28",
                "photoUrl": "/img/<asset uuid>", "reason": "...", "tag": "interest", "sponsored": false, "note": null }],
    "pills": [{ "label": "Start over", "act": { "t": "reset" } }],
    "groups": [{ "key": "budget", "label": "Budget", "mode": "one", "pills": [] }],
    "hint": "..."
  },
  "caps": { "typedLeft": 3, "guestDayLeft": 11 }
}
```

The response mapper copies only these fields. It never includes `TurnInfo`, the user's text, the parse details or
the model's raw answer.

Server steps, in order:

1. Validate the body (`validateSlots` rejects any non-vocabulary value with 400).
2. Session: read cookie `wfk_sid` (random 128-bit, `HttpOnly; Secure; SameSite=Lax`, 30 days); create a `session` row
   if missing. Device: cookie `wfk_dev` (random 128-bit, 1 year). `device_hash = HMAC-SHA256(DEVICE_HASH_KEY, wfk_dev)`.
   `ip_hash = HMAC-SHA256(daily_salt, client_ip)` where `daily_salt` is derived from `IP_HASH_KEY` and the IST day,
   so yesterday's hashes cannot be linked to today's. Client IP is the `CF-Connecting-IP` header, trusted only
   because Caddy accepts traffic from Cloudflare ranges only.
3. Per-IP limit (in process, A6): 30 typed turns per 10 minutes per `ip_hash`, as the demo route. Over the limit:
   429 `rate_limited`.
4. `CapStore.openChat` loads or creates the `chat` row and its `typed_count` and `tap_count`. Client-sent counts are
   never used.
5. Guest device cap: `guest_device_day.typed_count` for `(device_hash, IST day)` against `ops_setting.guest_daily_cap`.
6. Read `ops_setting` (cached 10 s) and `SpendStore.state(today)`. Model mode is `off` when `llm_disabled`, the day
   or month cap is reached, or `PARSER_MODEL_ENABLED` is not `1`; otherwise `real`.
7. Load the snapshot (`CatalogueReader`, cached by version and IST day).
8. Text events: `planTextTurn`. If `callModel`, also check that today's spend plus the worst-case cost of one call
   (`llmCost(1500, 400)`) stays under the cap; then call `SlotModel.parse` with a 2 s timeout (section 6.6).
9. `runTurn(ctx, snap, chatFromState, event, clock)`.
10. Writes in one transaction: chat counters, guest device counter (typed guest turns only), impressions for
    `shownIds` (`product_impression_day` upsert), `llm_usage` and any `spend_alert` rows, `history_entry` only when
    signed in (M3). No row contains text.
11. Respond. The message text goes out of scope when the handler returns.

### 6.3 Product page data: `GET /api/products/:id` and `GET /img/:assetId`

- `GET /api/products/:id` returns `ProductPage` (section 3.4) or 404 `not_found` when the product is not in
  `product_visible_at(now)`. The 404 is decided at the origin on every cache miss.
- Empty `material`, `pieces`, `cleaning` are omitted (thin products hide rows; no "Not listed").
- `whatWeChecked` comes only from `evidence_current_at(now)`. There is no other source for that block.
- Headers: `Cache-Control: public, s-maxage=300, stale-while-revalidate=60`.
- `GET /img/:assetId` streams a product photo from object storage only if the asset is the `photo_asset_id` of a
  visible product; otherwise 404. `Cache-Control: public, s-maxage=86400`. Evidence PDFs and authorisation letters are
  never served here; staff get 5-minute signed URLs in M2.

### 6.4 Rate limits and caps, summarised

| Limit | Source of the number | Where it is counted | Over the limit |
| --- | --- | --- | --- |
| Typed turns per guest chat | `ops_setting.guest_chat_cap` (5) | `chat.typed_count` | Bot reply with sign-in pill (as demo) |
| Typed turns per signed-in chat | `ops_setting.user_chat_cap` (10) | `chat.typed_count` | Bot reply |
| Pill taps per chat | `ops_setting.pill_tap_cap` (40, new) | `chat.tap_count` | Bot reply |
| Guest typed messages per device per day | `ops_setting.guest_daily_cap` (15) | `guest_device_day` | Bot reply with sign-in pill |
| Per IP | constant 30 per 10 min | in process | 429 |
| Model spend per day / month | `ops_setting.llm_daily_cap_paise` (2,500), `llm_monthly_paise` (50,000) | `llm_usage` | Model off; rules only; `spend_alert` rows at 50/80/100% |
| Provider-side ceiling | Anthropic Console monthly limit set by the client | provider | Model calls fail; rules fallback |

Clearing cookies resets the device cap; the per-IP limit and Cloudflare's rate limiting rule are the backstop. This
is accepted for M1 (risk R9).

Race note: two concurrent model calls can both pass the spend pre-check. The overshoot is at most (concurrent model
calls) × (worst-case cost of one call). At Haiku prices that is well under one rupee for 50 sessions.

### 6.5 Session handling, summarised

- The server is stateless about conversations. The client sends `chatId`, `slots`, `shown` and the new event. The
  server keeps only slots-derived rows and counters.
- `session` rows hold only `id`, `started_at`, `turn_count`, `ip_hash`, `device_hash` and are used only for caps.
- `chat` rows hold only `id`, `session_id`, `started_at`, counts.
- Retention: `session`, `chat` and `guest_device_day` rows older than 30 days are deleted by a nightly worker job
  (`retention.purge`). Aggregates in `metrics_daily` are computed before deletion and kept in a
  `metrics_daily_rollup` table (no ids).

### 6.6 Model route: production changes to `/api/parse`

- In production the model is called from inside `POST /api/chat/turn` (step 8), not from the browser. There is no
  public `/api/parse` endpoint in `backend/`. The demo keeps its own route unchanged.
- `backend/src/model/haiku.ts` reuses the demo's request exactly: model `claude-haiku-5-5`, `max_tokens 400`, thinking
  disabled, effort low, structured output with `MODEL_SLOT_SCHEMA`, frozen system prompt with prompt caching, SDK
  timeout 2,000 ms, `maxRetries: 0`. It sends only the new message (300 characters) and the current slots.
- Key: `ANTHROPIC_API_KEY` from the server environment (Docker secret file mounted at `/run/secrets/anthropic_api_key`,
  read once at start). Never in the client bundle. A build test greps `.next/static` for `sk-ant` and fails if found.
- Caps from the database (section 6.4). `llmCost` takes the exchange rate from `ops_setting.usd_inr_rate` (new column,
  default 95, the value hard-coded in `lib/parser.ts` today; finding F27).
- Answer handling: `validateModelSlots` then `mergeModelBelowRules`, as in the demo. On timeout, provider error, bad
  JSON or a non-`end_turn` stop: rules result, zero cost, a counter increment (`model_failures` by reason, in
  `metrics_daily`).
- Logging: the model call logs only `{ event: "model_call", ok, reason, ms, tokensIn, tokensOut }`.
- The model provider receives the message text. That is listed in `providers.md` with the provider's retention; see
  open question Q7.

### 6.7 `GET /out/:id` (click-out)

Query: `pos` (integer 1 to 12), `src` (`chat` or `wishlist`), `c` (chat id), `s` (coded slots, base64url JSON).
Every other query parameter is ignored. Steps:

1. Look up the product in `product_visible_at(now())` and its active `purchase_route`. Missing: 404 page "Link not
   available", no event.
2. Destination = `purchase_route.url` exactly (it is already `^https?://` by CHECK). No part of the request is used to
   build it. If `purchase_route.terms` has `click_param` (a parameter name), the server appends `<click_param>=<event id>`.
3. Validate `s` with `validateSlots`; invalid or missing gives `{}`. `src=wishlist` always stores `{}` and no chat id.
4. Insert `redirect_event` (product, route id, position, session id, chat id, source, sponsored flag if the card was
   in the paid slot, slots). The sponsored flag comes from `sp=1` only when the product's `sponsored_until` is current;
   otherwise false.
5. Respond `302` with `Location: <destination>`, `Cache-Control: no-store`, `Referrer-Policy: strict-origin-when-cross-origin`.

### 6.8 `GET /api/meta` and `GET /api/health`

- `/api/meta`: vocabulary (bands, budgets, categories, interests, occasions with labels), result limits, catalogue
  version. `s-maxage=300`.
- `/api/health`: `{ ok, db, version }`; checks a `SELECT 1`. Not cached. Used by Caddy and the uptime monitor.

### 6.9 CDN cache and purge rules

| Path | Cloudflare | Origin header | Purged when |
| --- | --- | --- | --- |
| `POST /api/chat/turn` | bypass | `no-store` | never cached |
| `GET /out/:id` | bypass | `no-store` | never cached |
| `GET /api/products/:id` | cache | `s-maxage=300, swr=60` | publish, unpublish, suspend, price, photo, evidence, route change of that product |
| `GET /img/:assetId` | cache | `s-maxage=86400` | photo replaced or product hidden |
| `GET /api/meta` | cache | `s-maxage=300` | vocabulary or `ops_setting` change |
| pages (M2+) | cache by rule | per page | as products |

- Triggers write `cdn_purge_outbox` rows inside the same transaction as the change (`0013`). The worker job
  `cdn.purge` drains the outbox every 30 s, maps product ids to URLs, and calls the Cloudflare purge-by-URL API
  (30 URLs per call). A failed call is retried by pg-boss with backoff; the row stays until it succeeds.
- The nightly sweep returns suspended ids; their purge rows come from the same trigger.
- Short `s-maxage` bounds the damage if a purge fails: at most 5 minutes of a stale product page. A stale cached page
  can never send anyone to a hidden product, because `/out/:id` is never cached and checks visibility at the origin.
- In-process caches: the snapshot (key: catalogue version + IST day) and core's rank cache (key includes both). A
  version bump makes both miss on the next turn.

---

## 7. Click-out and metrics

### 7.1 Redirect event schema

`redirect_event` as in `schema.sql`: `id`, `at`, `product_id`, `purchase_route_id`, `position`, `session_id`,
`chat_id` (NULL for wishlist clicks), `source` (`chat` or `wishlist`), `sponsored`, `slots` (coded, checked by
`slots_are_coded`). New index on `chat_id`. No IP, no user agent, no user id, no child profile id.

### 7.2 Counting chats and clicks

- A **chat** is one `chat` row with `turn_count >= 1`. Same as `chatMetrics` in the demo (`turns > 0`).
- A **click** is one `redirect_event` row. Clicks from the same session on the same product within 10 seconds count
  once in the metrics views (double-click protection); the rows are all kept.
- Bots: Cloudflare's bot handling in front; clicks with no `session_id` (no cookie) are counted separately.

### 7.3 The three success numbers

`0016_metrics.sql`:

```sql
CREATE VIEW metrics_daily AS
WITH chats AS (SELECT app_today(started_at) AS day, count(*) AS n FROM chat WHERE turn_count >= 1 GROUP BY 1),
     clicked AS (SELECT app_today(e.at) AS day, count(DISTINCT e.chat_id) AS chats_with_click, count(*) AS chat_clicks
                 FROM redirect_event e WHERE e.source = 'chat' AND e.chat_id IS NOT NULL GROUP BY 1),
     sales AS (SELECT sold_on AS day, count(*) AS n, sum(amount_paise) AS paise FROM brand_sales_report GROUP BY 1)
SELECT d.day, c.n AS chats, k.chats_with_click,
       round(k.chats_with_click::numeric / NULLIF(c.n, 0), 4) AS click_share,
       round(k.chat_clicks::numeric / NULLIF(c.n, 0), 4)      AS clicks_per_chat,
       s.n AS sales, s.paise AS sales_paise
FROM (SELECT day FROM chats UNION SELECT day FROM clicked UNION SELECT day FROM sales) d
LEFT JOIN chats c USING (day) LEFT JOIN clicked k USING (day) LEFT JOIN sales s USING (day);
```

1. **Click share**: chats with at least one brand click ÷ chats.
2. **Clicks per chat**: chat clicks ÷ chats.
3. **Brand-reported sales**: count and total from `brand_sales_report` (imported by CSV, section 8.5).

`metrics_product` gives clicks and sales per product. A test (`backend/test/api/metrics.test.ts`) loads the demo's
events and sales through the loader and checks the view against `chatMetrics(d)` for the same data.

Also tracked as counters only (from `01-overview.md`): share of typed turns handled by rules vs model, zero-slot
parses, no-match rate, redirect-to-published ratio, products suspended by the sweep per week. These come from
counter columns added to `metrics_daily_rollup` by the turn handler (`turns_rules`, `turns_model`, `turns_zero_slot`,
`turns_no_match`, `model_failures`), incremented in the same transaction as the turn.

### 7.4 What is logged and what is never logged

| Logged | Never logged anywhere (DB, app logs, proxy logs, error reports, analytics) |
| --- | --- |
| Coded slots on `redirect_event`, `history_entry` (signed in, M3) | Message text, in any form, truncated or hashed |
| Product ids on cards (`product_impression_day`, per day counts) | The model's raw answer |
| Chat and session counters, salted daily-rotating IP hash, device hash | Raw IP address, user agent, referrer |
| Route id, position, sponsored flag, source of a click | Child profile id or label on any event or history row |
| Model call: ok/fail reason, ms, token counts, cost | Request bodies, cookies, `Authorization` headers |
| HTTP: method, route template, status, duration | Full URLs with query strings (only the route template, e.g. `/out/:id`) |

---

## 8. CSV import and export

### 8.1 Column contract

Matches `02-database.md`. Header row required, in this order:

`id, brand, source_url, name, price_inr, price_as_of, category, age_min_months, age_max_months, interests, material,
pieces, availability_note, short_description, giftable, curator_boost`

Export adds one read-only column at the end, `status`, so a curator can see the stage (the demo's export has
`status`; finding F12). Import ignores `status`: CSV never publishes or unpublishes.

| Column | Rule |
| --- | --- |
| `id` | blank = new product; otherwise an existing product uuid, else row error |
| `brand` | brand uuid, or a brand name matching exactly one brand case-insensitively; else row error |
| `source_url` | `https://` or `http://`, host equals or is a subdomain of the brand's host; unique |
| `name` | 1 to 200 characters |
| `price_inr` | number > 0 with at most 2 decimals; stored as paise |
| `price_as_of` | `YYYY-MM-DD`, not in the future (IST) |
| `category` | slug in `category` table, or blank |
| `age_min_months`, `age_max_months` | integers, 0 ≤ min < max ≤ 179 (13+ ends at 179), or both blank |
| `interests` | pipe-separated slugs in `interest_tag`, at most 10, no duplicates |
| `material`, `pieces`, `availability_note` | at most 200 characters |
| `short_description` | at most 1,000 characters |
| `giftable` | `true` / `false` / blank (false) |
| `curator_boost` | integer 0 to 10, blank = 0 |

New products are created as `discovered`. CSV is a curator action, so it may set category, age and interests. The
scraper's `csv` adapter (M4) is a different path and may not.

### 8.2 Validation and row-level errors

`validateProductRows(rows, vocab, brands): { valid: ProductRow[]; errors: { line: number; column: string; code: string; message: string }[] }`
in `packages/core/src/csv.ts`. Line numbers count the header as line 1, as `parseSalesCsv` does. Codes:
`unknown_id`, `unknown_brand`, `ambiguous_brand`, `bad_url`, `host_mismatch`, `duplicate_url`, `bad_price`,
`bad_date`, `unknown_category`, `unknown_interest`, `bad_age`, `too_long`, `bad_boolean`, `bad_boost`, `bad_header`.
All rows are validated first. **If any row has an error, nothing is written** and the report lists every error.
Otherwise all rows are applied in one transaction.

### 8.3 Batch limits

500 data rows per file, 2 MB per file. Over: the whole file is rejected with `too_many_rows` or `file_too_large`.

### 8.4 Round trip and formula-injection protection

- Export writes `id`, so re-importing an edited export updates rows instead of duplicating them.
- Export prefixes a cell with `'` when it starts with `=`, `+`, `-`, `@`, a tab or a carriage return (`toCsv` today
  misses tab and carriage return; finding F13).
- Import removes exactly one leading `'` when the next character is one of those six, so an exported
  `short_description` of `- great for travel` survives a round trip unchanged (today it would gain a `'`).
- Test: export the demo catalogue, import it, export again; the two files are byte-identical, and no row changed.

### 8.5 Brand sales report import

Header `date,brand_id,product_id,order_ref,amount_inr` as `SALES_HEADER` today. Same rules as `parseSalesCsv` (bad
date, unknown brand or product, product not that brand's, amount ≤ 0, duplicate order ref within the file and against
`brand_sales_report (brand_id, order_ref)`), plus `amount_inr` stored as paise. How brands identify products is open
question Q5.

### 8.6 How it runs and how it is tested

- **M1 (no admin UI yet):** `npm run csv:import -- --file products.csv --by <staff email>` uploads the file to the
  private bucket under `imports/<uuid>.csv`, inserts an `import_run` row, and queues pg-boss job `csv.import` with the
  run id. The worker validates, applies, writes the result into `import_run.errors`, and the CLI waits and prints it.
  `npm run csv:export -- --out products.csv` reads directly.
- **M2:** the admin CSV screen calls `POST /api/admin/csv/import` (multipart, staff only), which does the same upload
  and queue, and `GET /api/admin/csv/export`.
- Product changes from CSV go through normal SQL, so version bumps, outbox rows and the gate all apply.
- Tests (`backend/test/csv/*.test.ts`): every error code with a one-row file; 501 rows rejected; all-or-nothing (one
  bad row, zero writes); round trip byte-identical; formula prefix for each of the six characters; host mismatch;
  synthetic host rejected in production (via the guard); sales duplicates within the file and against the table.

---

## 9. Admin, auth, consent, accounts, wishlists, scraper (milestones 2 and later)

Order and dependencies. Each milestone also gets its own plan file before it starts.

### M2: Google login, staff roles, admin UI (needs M1)

- Auth.js with Google (A1). Session cookie, database session table from Auth.js's Postgres adapter (or JWT sessions;
  decide in the M2 plan). `app_user.role` from `STAFF_ALLOWLIST` (emails → role) applied at each sign-in; anyone not
  on the list is `parent`.
- Admin screens ported from `apps/demo/app/admin/*`: pipeline board, product editor (profile versions, reason lines,
  evidence upload to private storage with signed URLs, gate view from `publish_gate()`), stage moves with
  `product_status_log` and skip reasons, publish and unpublish, CSV screen, events and metrics, Ops settings, spend
  alerts. Every write goes to `audit_log`.
- Roles: curator edits; approver approves evidence, profiles and reason lines and publishes; owner changes
  `ops_setting` and the allowlist. Enforced in route handlers and with database roles where practical.
- Needs from the client: a Google Cloud project and OAuth client in their account, the staff allowlist, who
  approves evidence.

### M3: parent accounts, saved, history, deletion, consent, child profiles, wishlists (needs M2 auth)

- Google sign-in for parents, saved items, history (`history_entry`: slots and product ids only, never a child
  profile id), "Delete my account" (cascade, `deletion_request`, confirmation that backups age out within 30 days).
- Consent: `consent_record` with `notice_version`, `notice_text_hash`, `verification_method`. The only method built
  is `declaration`, a placeholder. **A tick box is not verifiable parental consent**; the UI and docs must say the
  verification standard is pending. Withdrawal deletes all of the user's child profiles in the same transaction
  (the schema has no mechanism for this today; finding F38).
- Child profiles: behind `feature_flag.child_profiles`, **off in production** until the client confirms the
  verification standard in writing. The DB trigger from `0010` rejects inserts while the flag is off. Only `Child N`
  label, age band and interests.
- Wishlists: random `share_code` (at least 128 bits), preset titles, `bought_at` set by anyone with the link,
  `/out/:id?src=wishlist` clicks with no chat id and no slots.
- Needs from the client: privacy notice text and version, the verification standard (written), deletion
  confirmation wording.

### M4: scraper and model hardening (needs M2 admin for the diff queue)

- `Fetcher` interface with undici: http/https only, ports 80 and 443 only, DNS resolved once and the connection
  pinned to that IP, private and reserved ranges refused (section 11.6 table), every redirect hop re-checked, at most
  5 redirects, 10 s timeout, 2 MB cap, honest user agent with contact URL, `robots.txt`, 1 request per second per
  host, conditional GET.
- Adapters from `core/src/scraper/adapters.ts`, fixtures as files `fixtures/<site>/<yyyy-mm-dd>/` with
  `expected.json`, regression in CI (blocking), weekly live-drift job (non-blocking alert).
- Weekly refresh per brand (pg-boss schedule): snapshot, `scrape_diff` for price and availability, dead page
  auto-suspend, `last_checked_at` bump on no change.
- The scraper runs under a database role `wfk_scraper` with column-level grants: it can insert `product` rows only
  with `brand_id, source_url, name, price_paise, price_as_of, short_description, availability_note, photo_asset_id`,
  write `scrape_*` tables, and nothing else. It has no grant on `category_slug`, `age_*`, `product_interest`,
  `reason_line`, `evidence`. Hard constraint 7 is enforced by Postgres, not by trust.
- Scraped text is stored in `scrape_snapshot.parsed` and shown to curators as data. If a model ever suggests tags,
  the text goes in delimiters, output is enum-validated, labelled "AI draft", and never auto-applied.
- Model hardening: production key and spend ceiling in the client's Anthropic account, alert emails, an eval run of
  the golden set against the real model before switching `PARSER_MODEL_ENABLED=1` in production.
- Needs from the client: launch brand list with platforms (main price lever, `Thoughts&Questions.md`), signed
  authorisation letters, the Anthropic account and ceiling.

---

## 10. Environments and deployment

### 10.1 Dev

- `docker compose -f docker/compose.yml -f docker/compose.dev.yml --profile dev up` starts Postgres 16, MinIO
  (bucket `wfk-dev`, created by an init container), web (`next dev` in `backend/`), worker (`tsx watch`). Caddy is
  optional in dev.
- `npm run db:init -- --env dev && npm run db:migrate && npx tsx scripts/load-demo-data.ts` gives a working
  catalogue (hand-made plus synthetic).
- The demo still runs alone with `npm -w apps/demo run dev`; it needs none of this.

### 10.2 CI (GitHub Actions, A5)

One workflow `.github/workflows/ci.yml`, on every push and pull request:

1. `npm ci` at the root.
2. Typecheck all workspaces: `npx tsc -p apps/demo --noEmit`, `-p packages/core`, `-p backend`.
3. Demo suites: `npm run test:logic`, `test:golden`, `test:ranking`; `npm -w apps/demo run build`.
4. Core unit tests and purity test: `npm -w @wfk/core test`.
5. Postgres 16 service container. `npm run db:init -- --env ci`, `npm run db:migrate`.
6. `npm run test:schema`, `test:parity`, `test:api`, `test:privacy`, `test:security`, `test:csv`.
7. Kysely types check: regenerate `backend/src/db/types.ts` with `kysely-codegen` and fail on diff.
8. `npm -w @wfk/backend run build`; the `sk-ant` grep over `.next/static`.
9. On `main` only: build and push Docker images tagged with the commit sha.

The load test (section 11.8) and the EXPLAIN check run in a separate manual workflow, because they need more time.

### 10.3 Staging (synthetic data allowed)

- Same Compose file on the VPS under a separate project name and database (`wfk_staging`), `WFK_ENV=staging`,
  `deployment_env = staging`, its own bucket and its own Cloudflare hostname (`staging.<domain>`) behind Cloudflare
  Access (team only).
- Loaded with `load-demo-data.ts` (hand-made plus synthetic). Model off unless testing it.
- "STAGING" banner and `X-WFK-Env: staging` header (section 4.7).

### 10.4 Production (synthetic hard-blocked)

- `WFK_ENV=production`, `deployment_env = production` (immutable), synthetic guard active, startup check active.
- Child profiles flag off. Sponsored slot per Q4.
- Deploy: `docker compose pull && docker compose run --rm migrate && docker compose up -d web worker`. Rollback:
  set the previous image tag and `up -d` again.

### 10.5 Secrets, backups, restore drill, monitoring

**Secrets.** Stored on the VPS as Docker secret files under `/etc/wfk/secrets/` (mode 600, owned by root), mounted
into containers: `database_url`, `anthropic_api_key`, `ip_hash_key`, `device_hash_key`, `s3_access_key`,
`s3_secret_key`, `cloudflare_api_token` (purge-only scope), later `google_client_secret`, `auth_secret`. Never in the
repo, never in images, never in logs (`config.ts` redacts). The client holds the master copy in their password
manager. Rotation steps in `docs/runbooks/secrets.md`.

**Backups.** The `backup` container runs nightly at 02:00 IST: `pg_dump -Fc` → upload to the private bucket under
`backups/` with server-side encryption. The bucket has a lifecycle rule deleting `backups/` objects after 30 days
(the DPDP/B5 deletion promise). After each run it pings a heartbeat URL; a missed ping alerts.

**Restore drill** (`scripts/restore-drill.sh`, monthly, and before go-live): download the newest dump, restore into
a scratch Postgres container, run `npm run test:schema -- --existing-db` (read-only checks: migrations table matches
files, row counts above zero, `SELECT version FROM catalogue_state`), record date, dump age, restore time and result in
`docs/runbooks/restore-log.md`. Done when a person other than the author has run it once from the runbook alone.

**Monitoring the client can own (B6):**

| Signal | How | Alert to |
| --- | --- | --- |
| Site up | external uptime check on `/api/health` every 1 min | client ops email |
| Backup ran | heartbeat ping from the backup container | client ops email |
| Disk above 80% | cron script on the VPS pings a heartbeat only when below | client ops email |
| Model spend 50/80/100% | `spend_alert` rows; worker job emails them | client ops email |
| Sweep suspended more than 10% of published products | worker job threshold | client ops email |
| Container restarts | Docker restart policy plus a daily summary | client ops email |

Sending email needs a provider; see open question Q9.

### 10.6 First draft of `providers.md`

| Provider | Purpose | Data fields sent | Region | Retention | Deletion |
| --- | --- | --- | --- | --- | --- |
| VPS host (client chooses, India region; Q9) | Runs web, worker, Postgres, Caddy | Everything in the database | India (required) | Until the client deletes the server | Client deletes server and volumes |
| Cloudflare (free) | DNS, TLS, CDN cache, bot and rate limiting | Requests: IP, headers, URLs (no bodies cached for POST) | Global edge | Per Cloudflare policy; no logs export on free plan | Purge cache; close account |
| Object storage (S3-compatible; client chooses, Q9) | Evidence PDFs, photos, CSV uploads, nightly dumps | Files; dumps contain the whole database | Prefer India | Dumps 30 days (lifecycle); others until deleted | Lifecycle rule; delete bucket |
| Anthropic (Claude Haiku 5.5) | Reads chat messages the rules cannot | The new message (≤300 chars) and current coded slots | Per Anthropic | Per Anthropic API terms (Q7) | Per Anthropic terms |
| Google (Sign in with Google, M2) | Login | Google subject id, email, name | Global | Account lifetime | Account deletion |
| GitHub | Code and CI | Source code, CI logs (no production data) | Global | Repo lifetime | Delete repo |
| Vercel | Hosts the demo only | Demo traffic; optional model key for the demo | Global | Per Vercel | Delete project |
| Uptime and heartbeat service (client chooses, Q9) | Alerts | Health URL status only | Filled in when chosen (Q9) | Filled in when chosen (Q9) | Delete account |
| Email sender (client chooses, Q9) | Alert emails | Alert text (no personal data) | Filled in when chosen (Q9) | Filled in when chosen (Q9) | Delete account |
| Sentry (optional, not in M1) | Error reports | Stack traces, scrubbed (no bodies, no cookies) | Choose EU/US | 30-90 days | Delete project |

Enforcement: all outbound HTTP from backend code goes through `backend/src/egress.ts`, which allows only hosts listed
in `backend/src/providers.ts`. `backend/test/providers.test.ts` fails if a host in `providers.ts` has no row in
`providers.md` or the other way round.

---

## 11. Testing strategy

Runner: existing demo suites stay as `tsx` scripts. New tests in core and backend use Vitest (PD14).

### 11.1 Hard constraints: mechanism and test

| # | Constraint | Enforcing mechanism | Test that proves it |
| --- | --- | --- | --- |
| 1 | No raw chat text stored or logged | Server stateless about text (6.2); strict `slots_are_coded` (4.8); response allowlist; logger logs no bodies or query strings; Caddy access log format without query; Postgres `log_parameter_max_length_on_error = 0`; no analytics | `test:privacy` canary test (11.4); schema test rejects free text in every slot value; column-name check (4.3 item 9) |
| 2 | The model never writes text a parent sees | Model output is the closed `MODEL_SLOT_SCHEMA` form; `validateModelSlots` drops off-list values; replies are templates in core; card reasons are `reason_line` rows | Model stub returns slot values and extra string fields containing a canary; canary never appears in the response; every card `reason` equals an approved `reason_line.text` |
| 3 | No record, no line | `product_visible_at` hides products with missing or expired evidence; `whatWeChecked` reads only `evidence_current_at`; cert answers only from snapshot evidence; gate trigger; single SQL authority plus gate parity (5.5) | Gate/visibility parity test; product page test: expire evidence → 404 and no line; cert question with no record → refusal template |
| 4 | Gender is wording only | `search` never reads `slots.gender`; snapshot has no gender field; catalogue has no gender column | Parity cases and a core test: every ranking case with `gender: boy`, `girl`, unset gives identical `ranked` |
| 5 | Sponsored cannot bypass gate, visibility or caps | Sponsored pick is from the visible, filtered candidate list only, and respects the counters (D18) | `test:ranking` hard checks; parity sponsored cases; API test: sponsored product made invisible never appears |
| 6 | Client destinations never followed | `/out/:id` builds the destination from `purchase_route.url`; ignores all other query parameters | Security test: `?url=`, `?dest=`, `?next=`, `?redirect=` with an evil host; `Location` always equals the route URL; hidden product → 404, no event |
| 7 | Scraped text is data; scraper never sets band, category, interests | `wfk_scraper` DB role with column grants (M4); no model auto-apply | M4: as `wfk_scraper`, `UPDATE product SET category_slug` and `INSERT INTO product_interest` fail with permission denied |
| 8 | Child data minimal, no tracking of children | Child profile columns are band and interests only; flag off in production with DB trigger; no FK or column linking events to profiles; profile act resolved to slots before logging | Schema test (4.3 items 7, 9); API test: a turn using a profile act stores no profile id anywhere (search all tables for the uuid) |
| 9 | Every outbound dependency in `providers.md` | Egress allowlist `providers.ts` | `providers.test.ts` (10.6); egress test: fetch to an unlisted host throws |
| — | Synthetic data blocked in production | 4.7 | `synthetic-guard.test.ts` |

### 11.2 Unit tests (core)

- Existing: `test:logic` (smoke), `test:golden` (245/246 floor), `test:ranking` (hard properties).
- New in `packages/core/test/`: `clock.test.ts` (`dayOf` at UTC and IST boundaries: 18:29 UTC vs 18:30 UTC),
  `snapshot.test.ts` (`snapshotFromData` equals filtering with `visibility`), `validate.test.ts` (every vocabulary
  value accepted, every off-list value and free text rejected), `csv.test.ts` (8.2, 8.4), `claims.test.ts`
  (patterns match the same strings as the old regexes), `purity.test.ts`.

### 11.3 Schema and migration tests

Section 4.3, items 1 to 11.

### 11.4 Privacy tests (`npm run test:privacy`)

1. Start the backend and worker in-process with logs captured to memory, against a fresh database.
2. Send 20 turns containing the canary `ZQX-canary-7731 my daughter Aisha` in different positions, including turns
   that call the model stub, turns over the caps, an invalid body that fails validation, and a turn where the
   handler is forced to throw.
3. Click out once with the canary in `?s=` and in an extra query parameter.
4. Assert the canary (and `Aisha`) appears in none of: `pg_dump --data-only` of the database, captured web and worker
   logs, captured Caddy access log (in the Compose variant of the test), the error-report transport stub, response
   bodies other than the ones the client itself sent.
5. Mutation check: a variant that logs `req.body` must make the test fail.

### 11.5 API tests (`npm run test:api`)

Chat turn happy paths (pill, multi-pill, text, text plus pills, conflict, cert, advice, out of range, no match with
budget step, relax pills), each cap, model failure fallback, spend cap reached → rules only and an alert row,
product page (visible, hidden → 404, thin product hides rows), `/img` (visible product photo vs evidence asset → 404),
`/out` (event row contents, wishlist source), metrics view against `chatMetrics`.

### 11.6 Security tests (`npm run test:security`)

- `/out` ignores client destinations (11.1 row 6); method other than GET → 405.
- CSV injection: export of cells starting with `=`, `+`, `-`, `@`, tab, carriage return is prefixed; import strips
  exactly one prefix.
- SSRF guard table for the M4 `Fetcher` (written in M1 as a pure function `isAllowedTarget(url, resolvedIps)` in
  core, so it can be tested now). Every row must be refused unless marked allowed:

| Input | Why |
| --- | --- |
| `http://127.0.0.1/`, `http://127.1/`, `http://localhost/` | loopback |
| `http://2130706433/` | decimal IPv4 for 127.0.0.1 |
| `http://0x7f000001/`, `http://0x7f.0.0.1/` | hex IPv4 |
| `http://0177.0.0.1/` | octal IPv4 |
| `http://0.0.0.0/` | unspecified |
| `http://10.0.0.1/`, `http://172.16.0.1/`, `http://172.31.255.255/`, `http://192.168.1.1/` | RFC 1918 |
| `http://100.64.0.1/` | carrier-grade NAT |
| `http://169.254.169.254/` | link-local, cloud metadata |
| `http://[::1]/`, `http://[::ffff:127.0.0.1]/`, `http://[::ffff:7f00:1]/` | IPv6 loopback and mapped IPv4 |
| `http://[fc00::1]/`, `http://[fe80::1]/` | IPv6 unique-local and link-local |
| `http://brand.example@127.0.0.1/` | userinfo trick |
| `http://good-brand.test/` resolving to `10.0.0.5` | DNS name resolving to a private address |
| first resolution public, second private (rebinding) | the connection must use the first, pinned address |
| redirect from a public URL to `http://127.0.0.1/` | each hop re-checked |
| `file:///etc/passwd`, `gopher://x`, `ftp://x` | scheme not allowed |
| `http://brand.example:8080/` | port not allowed |
| `https://brand.example/p/1` resolving to a public address | **allowed** |

  The demo's guard (`lib/scraper.ts:111`) is a string-prefix check that misses most of these rows (finding F14).
- Headers: CSP on pages, `X-Content-Type-Options`, `Strict-Transport-Security` via Caddy.
- The key grep over the client bundle (6.6).

### 11.7 Parity tests

Section 5.

### 11.8 Load test (B1)

- Tool: k6 script `backend/test/load/chat.js`, run against staging (or the Compose stack on a VPS of the production
  size) with the model in simulated mode (a stub with a fixed 400 ms delay on 15% of typed turns, near the demo's
  model share of 13.4%).
- 50 virtual users (PROVISIONAL, Q6), each a session: 1 typed turn, 2 pill turns, 1 typed turn, 1 product page, 1 click-out, think time
  3 to 8 s, for 10 minutes.
- PROVISIONAL targets until the B1 text says otherwise (open question Q6): no errors; p95 latency of `POST /api/chat/turn` at most
  800 ms for rules-only turns; snapshot rebuilt at most once per version bump per process; Postgres CPU under 50%.
- Also run once with a catalogue version bump every 60 s to measure the rebuild cost under load.

### 11.9 Acceptance script mapped to How it works B2 to B5

File: `docs/acceptance/m1-acceptance.md`, one row per How it works entry, run on staging. M1 has no UI, so the M1
column says how to check it through the API or the database; later milestones fill the UI column.

| ID | How it works entry | M1 check | Milestone for full UI check |
| --- | --- | --- | --- |
| B2 | Guest discovery and follow-up | turn "something for a 6 year old": cards plus groups for budget, interests, recipient, gender, occasion, extras | UI (Q1) |
| B2 | Pick several pills at once | `act: multi` with budget, two interests, recipient → one turn, one search | UI |
| B2 | Type and tap together | text "under 2000, he loves space" with `acts: [budget 500]` → budget 2000 | UI |
| B2 | Gender for wording only | same query with boy, girl, none → identical cards | UI |
| B2 | Price and age filters | funnel counts in a debug-only test hook (not in the API response) | UI |
| B2 | No-result response | "music toys for a 4 year old under 500" → budget step; "books under 300 for a 13 year old" → relax pills | UI |
| B2 | How many results | 3 for specific, 6 for vague; change `ops_setting` limits → counts change | M2 admin |
| B2 | Gift occasion | "gift for my nephew, 6 years" → occasion group | UI |
| B2 | Non-product questions | "my toddler has tantrums at bedtime" → refusal + one related pill | UI |
| B2 | Google login, saved items, history | n/a | M3 |
| B2 | Child profiles with consent | flag off in production verified; insert rejected | M3 |
| B2 | Shareable wishlist | n/a | M3 |
| B2 | Personalised products | "personalised name puzzle for a 4 year old" → only products with a note | UI |
| B2 | Affiliate disclosure and active route | product page `route.disclosure` differs by kind; product with inactive route cannot publish (gate) | UI |
| B2 | Redirect event | `GET /out/:id` → 302 and one `redirect_event` row | M2 admin |
| B2 | CSV import and export | CLI import/export round trip | M2 admin |
| B2 | Publish and unpublish | SQL status change → page 404, purge row | M2 admin |
| B3 | Absent or expired evidence | expire the stacker's ISI evidence → gone from search and page | M2 admin |
| B3 | Unsupported certification request | "CE marked toys for a 2 year old" refused; "ISI certified ..." names only products with a record | UI |
| B3 | Required to publish | `publish_gate()` lists 11 checks for Felt fairy wings; photo fails | M2 admin |
| B3 | Thin products | page omits empty rows; `playSource = type` labelled | UI |
| B3 | Stage skipping with a recorded reason | SQL move with `skipped_reason` logged | M2 admin |
| B4 | Scraper, fixtures, regression | adapters regression runs in CI (core) | M4 |
| B4 | Changed values need approval | n/a | M4 |
| B5 | No raw chat stored, provider register, deletion | `test:privacy` passes; `providers.md` exists; backup lifecycle 30 days configured | M3 for account deletion |
| Ops | Synthetic test catalogue | staging has it; production guard test passes | — |
| Ops | Same products every time? | `product_impression_day` populated; exposure query matches `exposure()` | M2 admin |

---

## 12. Work breakdown

Sizes assume one developer who knows TypeScript and Postgres, working in this repo, review time not included:
**S** = up to 1 day, **M** = 2 to 3 days, **L** = 4 to 5 days.

### 12.1 M1 tasks, in order

| ID | Task | Files | Depends on | Size | Verified by | Hard constraint |
| --- | --- | --- | --- | --- | --- | --- |
| T01 | Workspace move (commit 1 of 2.5) and Vercel root directory | `package.json` (root), `apps/demo/**`, `package-lock.json` | — | S | 4 demo commands green; Vercel preview loads 3 pages | — |
| T02 | Create core; move types, lexicon, parser (commits 2, 3) | `packages/core/**`, `apps/demo/lib/*` shims | T01 | M | golden 245/246; logic green | 1, 2 |
| T03 | Move gate, rank, chat, csv, wishlist, demo-data; split scraper (commits 4, 5) | same | T02 | M | `test:ranking` output identical | 3, 4, 5 |
| T04 | Clock, snapshot, TurnContext, ordinal tie-break, delete shims (commits 6 to 9) | `core/src/clock.ts`, `ports.ts`, `snapshot.ts`, `rank.ts`, `chat.ts`, `gate.ts` | T03 | L | `test:ranking` identical; core unit tests | 3, 4, 5 |
| T05 | Migrations 0001 to 0016, node-pg-migrate config, `db:init`, dev Postgres in Compose | `migrations/*`, `docker/compose*.yml` (postgres only), `backend/package.json` scripts | T01 | L | migrate up/down/up identical dump | 1, 3, 5, 8, synthetic |
| T06 | Schema tests | `backend/test/schema/*` | T05 | M | `test:schema` green; mutation of guard fails it | 1, 3, 8, synthetic |
| T07 | Kysely and codegen; db module | `backend/src/db/*` | T05 | S | codegen diff check in CI | — |
| T08 | Demo-data loader with publish-then-age | `scripts/load-demo-data.ts` | T04, T05 | M | loader report; gate parity for every product | synthetic |
| T09 | `PgCatalogueReader`, `PgProductReader`; 5,000-product EXPLAIN | `backend/src/readers/*`, `scripts/scale-synthetic.ts`, `docs/perf/snapshot-5000.txt` | T07, T08 | M | ≤ 500 ms; EXPLAIN committed | 3 |
| T10 | Parity test and report | `backend/test/parity/*`, `scripts/parity-report.ts`, `makeRankingCases` | T08, T09 | L | 0 differences; 5 mutation checks fail it | 3, 4, 5 |
| T11 | Backend skeleton: config and startup checks, logger with redaction, error format, health, egress allowlist | `backend/src/config.ts`, `log.ts`, `egress.ts`, `providers.ts`, `app/api/health` | T07 | M | startup check tests; egress test | 1, 9, synthetic |
| T12 | Cap, spend and event stores; session and device cookies | `backend/src/stores/*`, `backend/src/session.ts` | T11 | M | API cap tests | 1, 8 |
| T13 | Chat turn endpoint and model call | `backend/app/api/chat/turn/route.ts`, `src/turn/*`, `src/model/haiku.ts` | T04, T09, T12 | L | API tests; model failure tests | 1, 2, 4, 5 |
| T14 | Product page API, `/img`, `/api/meta` | `backend/app/api/products/[id]/route.ts`, `app/img/[assetId]/route.ts`, `app/api/meta/route.ts` | T09, T11 | M | API tests | 3 |
| T15 | `/out/:id`, redirect event, metrics views | `backend/app/out/[id]/route.ts`, `0016` | T09, T11 | M | security and metrics tests | 6, 8 |
| T16 | CSV import/export and sales import (core validators, CLI, worker jobs) | `core/src/csv.ts`, `backend/worker/jobs/csv-import.ts`, `sales-import.ts`, `backend/scripts/csv-*.ts` | T05, T07, T17 | M | `test:csv` | 1 (no text in errors beyond the row values the curator sent) |
| T17 | Worker with pg-boss: `csv.import`, `catalogue.sweep` (nightly 01:00 IST), `cdn.purge`, `retention.purge` | `backend/worker/*` | T07 | M | job tests with a fake Cloudflare client | 3, 8 |
| T18 | Dockerfiles, full Compose (web, worker, postgres, caddy, backup, minio in dev), Caddyfile | `docker/*` | T11, T17 | M | `compose up` on a clean machine; health green | 1 (Caddy log format) |
| T19 | CI workflow | `.github/workflows/ci.yml` | T06, T10 | S | green run on the branch | all |
| T20 | Privacy and security test suites | `backend/test/privacy/*`, `test/security/*`, `core/src/ssrf.ts` | T13, T15, T16 | M | suites green; mutation variants fail | 1, 2, 6, 7 |
| T21 | Load test | `backend/test/load/chat.js` | T13, T18 | S | targets in 11.8 | — |
| T22 | `providers.md`, runbooks (deploy, secrets, restore drill) | `providers.md`, `docs/runbooks/*`, `scripts/restore-drill.sh` | T18 | S | drill run by a second person | 9 |
| T23 | Staging deploy and M1 acceptance run | `docs/acceptance/m1-acceptance.md` | all | S | every M1 row checked | all |

### 12.2 Critical path and parallel lanes

Critical path: **T01 → T02 → T03 → T04 → T08 → T10 → T13 → T20 → T23**. About 1 + 3 + 3 + 5 + 3 + 5 + 5 + 3 + 1 = 29
working days of serial work for one person; with three people the elapsed time is set by this chain plus hand-offs,
roughly 6 to 7 weeks for M1 (assumes A3 and no waiting on client accounts).

| Lane | Person A (core) | Person B (database) | Person C (platform) |
| --- | --- | --- | --- |
| Week 1 | T01, T02 | T05 starts after T01 | T11 after T07 is stubbed; T18 Compose for Postgres and MinIO |
| Week 2 | T03, T04 | T05, T06, T07 | T11, T12 |
| Week 3 | T04 | T08, T09 | T17, T18 |
| Week 4 | T10 (with B) | T10 (with A), T16 | T14, T15 |
| Week 5 | T13 | T16 | T19, T22 |
| Week 6 | T20 | T21 | T23 staging |

With two people, C's lane is split between A (T14, T15, T19) and B (T11, T12, T17, T18, T22), and M1 takes about
7 to 8 weeks.

### 12.3 Milestones 2 to 4 outline

| Milestone | Main tasks | Depends on | Rough size |
| --- | --- | --- | --- |
| M2 | Auth.js Google, staff allowlist and roles, admin screens (pipeline, product editor, evidence upload, gate view, publish/unpublish, CSV, events, ops, spend), audit log, signed URLs; parent UI if Q1 says so | M1 | 3 to 4 weeks for 2 people (6 to 8 with parent UI) |
| M3 | Parent sign-in, saved, history, account deletion, consent records, child profiles behind the flag, wishlists | M2 auth | 2 to 3 weeks |
| M4 | Fetcher with SSRF guard, adapters and fixtures, regression CI, weekly refresh and diff queue, scraper DB role, model hardening and eval, launch checklist | M2 admin | 3 to 4 weeks |

These are outlines; each needs its own plan and confirmation before it starts.

### Files to change (M1)

Paths as they are today. Files under `lib/` and `scripts/` move to `apps/demo/` in T01 first.

| File | Change |
| --- | --- |
| `package.json` | Moves to `apps/demo/package.json`; a new root `package.json` with workspaces replaces it (T01) |
| `package-lock.json` | Regenerated at the root (T01) |
| `tsconfig.json` | Moves to `apps/demo/`, extends `tsconfig.base.json` (T01, T02) |
| `next.config.mjs` | Moves to `apps/demo/` unchanged (T01) |
| `lib/types.ts` | Moves to core; adds `RankProduct`, `ProductPage` (T02) |
| `lib/lexicon.ts` | Moves to core (T02) |
| `lib/parser.ts` | Moves to core; `llmCost` takes a rate (T02, T13) |
| `lib/gate.ts` | Moves to core; takes a `Clock`; regexes to `claims.ts` (T03, T04) |
| `lib/rank.ts` | Moves to core; snapshot input; ordinal tie-break (T03, T04) |
| `lib/chat.ts` | Moves to core; `TurnContext` and snapshot input (T03, T04) |
| `lib/csv.ts` | Moves to core; adds validators; tab and CR prefixes (T03, T16) |
| `lib/wishlist.ts` | Moves to core unchanged (T03) |
| `lib/seed.ts` | Moves to `core/src/demo-data/` (T03) |
| `lib/synthetic.ts` | Moves to `core/src/demo-data/` (T03) |
| `lib/fixtures.ts` | Moves to `core/src/demo-data/` (T03) |
| `lib/scraper.ts` | Splits: adapters to core, the rest stays in the demo (T03) |
| `lib/store.tsx` | Moves to `apps/demo/lib/`; calls the new core signatures (T04) |
| `scripts/ranking-cases.ts` | Moves to `apps/demo/scripts/`; exports `makeRankingCases(base)` (T10) |
| `scripts/smoke.ts` | Moves to `apps/demo/scripts/`; two file-path reads updated (T01) |
| `docs/CLAUDE.md` | File paths and commands after the move (T04) |
| `docs/docs/02-database.md` | Gate check counts, slot keys, search query, snapshot design (T04) |
| `docs/docs/06-demo-internals.md` | File map after the move (T04) |
| `docs/docs/schema.sql` | Replaced by a generated dump after `0016` (T05) |

### Files to create (M1)

| File | Purpose |
| --- | --- |
| `tsconfig.base.json` | Shared compiler options |
| `packages/core/package.json` | `@wfk/core` workspace |
| `packages/core/src/clock.ts` | `Clock`, `dayOf` |
| `packages/core/src/ports.ts` | Interfaces in section 3.4 |
| `packages/core/src/snapshot.ts` | `snapshotFromData` |
| `packages/core/src/validate.ts` | Strict slot validator |
| `packages/core/src/claims.ts` | Claim keyword patterns |
| `packages/core/src/ssrf.ts` | `isAllowedTarget` |
| `backend/package.json` | `@wfk/backend` workspace |
| `backend/next.config.ts` | Standalone output, tracing root |
| `backend/src/config.ts` | Environment validation and startup checks |
| `backend/src/log.ts` | Logger with redaction |
| `backend/src/egress.ts` | Outbound host allowlist |
| `backend/src/providers.ts` | Provider host list |
| `backend/src/readers/catalogue.ts` | `PgCatalogueReader` |
| `backend/src/model/haiku.ts` | Model call |
| `backend/worker/index.ts` | pg-boss worker |
| `backend/test/parity/search-parity.test.ts` | Parity test |
| `backend/test/schema/synthetic-guard.test.ts` | Synthetic guard test |
| `migrations/0001_enums.sql` | First migration (0002 to 0016 as in section 4.1) |
| `migrations/checksums.json` | Applied-migration checksums |
| `docker/compose.yml` | Compose stack |
| `docker/Caddyfile` | Reverse proxy |
| `scripts/load-demo-data.ts` | Demo-data loader |
| `scripts/scale-synthetic.ts` | 5,000-product generator |
| `scripts/restore-drill.sh` | Restore drill |
| `providers.md` | Provider register |
| `.github/workflows/ci.yml` | CI |
| `docs/acceptance/m1-acceptance.md` | Acceptance script |

---

## 13. Risks and mitigations

| # | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| R1 | SQL and demo ranking drift apart | Medium | High | One core copy; snapshot design; parity test at zero tolerance in CI; gate parity per product; claim patterns checked by test |
| R2 | The workspace move breaks the Vercel demo deploy | Medium | Medium | Commit 1 deployed as a preview from the branch before merge; Root Directory changed in the same window; rollback = revert commit 1 and restore Root Directory |
| R3 | Cache invalidation bugs show hidden or stale products | Medium | High | `/out` and the turn API are never cached and check visibility at origin; outbox with retries; `s-maxage=300`; extended bump triggers (F7); tests for each trigger |
| R4 | Synthetic data leaks into production | Low | High | Three guard layers (4.7); immutable environment row; host check; startup check; test with mutation check |
| R5 | The consent standard arrives late | High | Medium | Child profiles are behind a flag, off in production, DB-enforced; M3 can ship accounts without profiles |
| R6 | Real catalogue is much thinner than synthetic | High | High | Weights stay marked provisional; rerun `test:ranking --compare` on real data; depth grid (`minPerCell`) reported to the client weekly; relax pills and backfill already avoid dead ends |
| R7 | Model provider outage or spend spike | Medium | Low (outage) / Medium (spend) | Rules fallback with 2 s timeout; per-IP limit; guest caps; DB spend caps with 100% kill switch; provider-side monthly ceiling |
| R8 | Client is slow to curate | High | High | CSV import in M1; gate shows exactly what is missing; acceptance can run on staging with synthetic data; the client's weekly review capacity is asked for now (`Thoughts&Questions.md` section 3) |
| R9 | Guests reset the device cap by clearing cookies | Medium | Low | Per-IP limit, Cloudflare rate rule, spend caps |
| R10 | Snapshot memory or rebuild cost grows with the catalogue | Low | Medium | EXPLAIN and size check at 5,000; stored `asserted_claims` column as planned fallback; per-band loading behind the same interface |
| R11 | Time zone mistakes at the IST day boundary | Medium | Medium | `app_today()` single function; clock tests at 18:29 and 18:30 UTC; parity guard on `T0` |
| R12 | Client accounts (VPS, Cloudflare, storage, Anthropic) not ready for staging in week 5 | Medium | High | Ask now (Q9); dev and CI need none of them |
| R13 | node-pg-migrate SQL-file support differs from what this plan expects | Low | Low | Checked at T05; fallback is a 50-line runner applying files in a transaction with a `schema_migrations` table |

---

## 14. Open questions for me

Only questions that block part of the plan. Each has a recommendation.

**Q1. Who builds the parent-facing production UI, and in which milestone?**
None of the listed milestones builds the chat page, product page, saved items or click-out page for parents; M1 is
APIs only and the demo cannot be pointed at the API (it is built around `localStorage`).
*Recommended:* add it to M2 as a parallel lane: port the demo's pages and components into `backend/app/` (Next.js),
calling the M1 APIs. *Why:* the demo's UI is already reviewed and its logic is in core. *If different:* a separate
front-end app adds a workspace and a CORS and cookie design; leaving it later pushes the B2 UI acceptance rows past M2.

**Q2. Accept the snapshot design (visibility in SQL, other filters in core) instead of all filters in SQL?**
*Recommended:* yes (section 3.2). *Why:* keeps core synchronous and identical in both apps; one round trip per
version and day; parity is simpler and stronger. *If different:* core search becomes async, the demo's callers and
three test suites change, and the relax options need extra queries per turn.

**Q3. Is "today" the IST calendar day for evidence expiry, authorisation expiry, staleness and sponsored windows?**
*Recommended:* yes. *Why:* the business, brands and parents are in India; a certificate that expires "on the 30th" should
be valid all of the 30th in India. *If different (UTC):* `app_today()` changes to UTC, nothing else; products
expire 5.5 hours earlier than an Indian reader expects.

**Q4. Should the sponsored slot be on in production?**
The code exists (D18) and `ops_setting.sponsored_on` defaults to `true` in `schema.sql`, but `02-database.md` and the
`purchase_route.sponsored` comment say sponsored placement is out of scope.
*Recommended:* ship the logic, default `sponsored_on = false` in the migration, turn it on only after a priced change
under Clause 3. *If different:* keep `true`; add the "Sponsored" disclosure to the provider register and terms now.

**Q5. How will brands identify products in sales reports?**
`brand_sales_report.product_id` is our uuid; brands will not know it.
*Recommended:* accept either our product id or the product's `source_url` in the `product_id` column; match on either.
*If different:* a brand SKU column means a new `product.brand_sku` field, entered by curators.

**Q6. What does Schedule B1 require for load and latency?**
The plan uses 50 concurrent sessions and a p95 of 800 ms as provisional targets (11.8). *Recommended:* send me the B1 text
and I will replace the provisional targets. *If different numbers:* only the k6 thresholds and possibly the VPS size change.

**Q7. Should the client request zero data retention from the model provider?**
The provider receives the message text. "No raw chat stored anywhere" holds for our systems, but the provider's
retention applies. *Recommended:* ask Anthropic for zero data retention on the client's organisation if it is offered
for this model; otherwise record the provider's standard API retention in `providers.md` and the privacy notice.
*If no:* `providers.md` row states the standard retention.

**Q8. Will this plan's branch be reviewed as a pull request, or stay local until you say commit?**
*Recommended:* stay local (as instructed); when you say so, commit on `feat/prod-backend` with `AGENTS.md`'s refresh in a
separate commit. *If PR:* I open one against `main` containing only the plan file.

**Q9. When will the client's accounts exist (VPS in India, Cloudflare, object storage, Anthropic, an email sender for
alerts, uptime service)?**
*Recommended:* ask the client now for staging by week 5, created in the client's own name (they own accounts and pay
bills after handoff). *If later:* T22 and T23 slip; everything else runs on dev and CI.

### 14.1 Answers taken on 2026-12-09 (overrule any)

You asked me to decide what is best for production and start building. I took the recommended answer wherever the
question was mine to answer. Questions that need the client stay open.

| Q | Answer taken | Status |
| --- | --- | --- |
| Q1 | Parent UI is built in M2 inside `backend/app/`, as a parallel lane, calling the M1 APIs. | Decided |
| Q2 | Snapshot design: visibility in SQL, all other filters, scoring and caps in core over `CatalogueSnapshot`. | Decided; built in T03/T04 |
| Q3 | "Today" is the IST calendar day (`Asia/Kolkata`) in production; the demo keeps UTC. | Decided; `dayOf()` built in T03 |
| Q4 | Sponsored logic ships; `ops_setting.sponsored_on` defaults to `false` in the production migration. | Decided |
| Q5 | Brand sales reports accept our product id or the product's `source_url`. | Decided |
| Q6 | B1 load and latency numbers. | **Open: needs the client's Schedule B1 text.** Provisional targets stay. |
| Q7 | Zero data retention at the model provider. | **Open: needs the client to ask the provider.** |
| Q8 | Work stays local on `feat/prod-backend`; nothing is committed or pushed until you say so. | Decided |
| Q9 | Client accounts (VPS, Cloudflare, storage, model provider, email, uptime). | **Open: needs the client.** |

**Build decisions taken during T05 (2026-12-09, overrule any):**

- `db:init -- --env <name>` runs the migrations and then names the environment, so one command prepares a new
  database (section 10.1 listed `db:init` before `db:migrate`, which cannot work: the table comes from `0004`).
- The synthetic guard fails closed: a database with no `deployment_env` row is treated as production.
- `deployment_env` can never be updated in any environment, and cannot be deleted or truncated once it is production.
- `enforce_publish_gate` is an `AFTER` row trigger, not `BEFORE`, so the gate reads the row as written. With
  `BEFORE`, one `UPDATE` that publishes and removes the photo would pass.
- The CDN purge outbox also takes editorial profile and reason line changes, and every change to a published product
  except `last_checked_at` (the plan listed only status, price and photo).
- `slots_are_coded` caps the stored JSON text at 256 bytes (`octet_length`), not `pg_column_size`.
- `feature_flag` columns are `key`, `enabled`.
- Dev Postgres listens on `127.0.0.1:5442` (`docker/compose.dev.yml`); 5432 to 5434 are used by other local projects.
- Vitest 5 instead of 3: Vitest 3 pulls in packages with critical advisories.
- Migrations are run by `backend/scripts/db.ts` (node-pg-migrate's runner API) rather than the node-pg-migrate CLI,
  so the checksum check runs before every migrate and `DATABASE_URL` is validated with zod.

**Build decisions taken during T06 (2026-12-09, overrule any):**

- Test files are `*.spec.ts` (company standard), not `*.test.ts` as sections 4.2 and 4.3 say.
- The up/down/up check compares a catalogue snapshot (tables, columns, constraints, indexes, views, function bodies,
  triggers, enums) instead of `pg_dump`, so the suite needs no Postgres client tools on the machine.
- The template database has no `deployment_env` row; each test file names its own environment, so one run can test
  production, unnamed, CI and staging databases side by side.
- The suite creates and drops only `wfk_test_*` databases and refuses any host other than localhost.
- The `price` gate check cannot fail on its own (`price_paise > 0` and `price_as_of NOT NULL` are table
  constraints); the test asserts the constraint instead.
- Migration code shared by `scripts/db.ts` and the tests lives in `backend/src/db/migrations.ts`.
- Result: 102 tests green; making the synthetic guard a no-op fails 16 guard tests plus the checksum test.

**Build decisions taken during T07 (2026-12-09, overrule any):**

- `kysely-codegen` 0.20 with `backend/.kysely-codegenrc.json`. `npm -w backend run db:codegen` writes
  `backend/src/db/types.ts`; `-- --check` (CI step 7) fails when the file differs from the database. Both refuse a
  database whose applied migrations differ from the files, so the types always describe the committed migrations.
  Codegen only reads the database.
- Runtime parsing matches the generated types: `date` and `interval` stay text (a date is never shifted by a time
  zone), `int8` and `numeric` stay strings (no floating-point rounding of paise or the exchange rate), `timestamptz`
  is a `Date`. The parsers are set per pool, not on the global `pg.types`.
- `createDb()` in `backend/src/db/client.ts`: pool size, server-side `statement_timeout` (default 5 s),
  `application_name`, and `TimeZone=UTC` for every session; an idle-connection error is logged, never thrown.
  No query logging, so query values can never reach a log (hard constraint 1).

**Build decisions taken during T08 (2026-12-10, overrule any):**

- The loader is `backend/src/demo-data/load.ts` (so tests call it directly); `npm -w backend run db:load-demo` is the
  command line (`--base <instant>`, `--no-synthetic`). One transaction; it refuses production, an unnamed database,
  `WFK_ENV` other than dev/ci/staging, and a database that already has brands or products.
- Uuid prefixes per kind: products `00000000-`, brands `00000001-`, evidence `00000002-`, reason lines `00000003-`.
- Step 5.3.7 is done with temporaries computed at load time, not a fixed list: an expired authorisation gets
  `9999-12-31`, a missing photo a temporary asset, and every claim `missing_evidence_at(id, now())` reports a temporary
  approved evidence row. The real description is never replaced. All temporaries are removed after publishing and
  listed in the report. At T0 = 2026-12-01: 228 products loaded, 2 skipped (`b-syn-missing`, both unpublished),
  6 needed temporaries (2 authorisation, 4 evidence).
- Profile and reason-line `approved_at` = the demo base date; evidence `approved_at` = its issue date (00:00 IST).
  A profile without `playSource` is stored as `product`, as the demo renders it. Status-log actors are not stored.
- Gate parity (`npm run test:parity`, `backend/test/parity/demo-load.spec.ts`) compares the 10 shared keys and the
  asserted claims for every loaded product at T0 + 0, 10 and 26 days. Per PD8, a product whose demo profile is a draft
  is compared with that profile removed. Visibility parity stays with T10 (section 5.5).
- Deliberate breaks that fail the suite: dropping `sponsored_until`, dropping interests, keeping a temporary
  authorisation, ignoring PD8. `test:schema` and `test:parity` share `backend/test/helpers/` and must not run at the
  same time (each run drops every `wfk_test_` database).

**Build decisions taken during T09 (2026-12-10, overrule any):**

- `packages/core/src/ports.ts` holds `CatalogueReader`, `ProductReader` and `ProductPage` as type aliases (the rest of
  the port list in section 3.4 is added by the task that needs it).
- `pgCatalogueReader` caches one snapshot by catalogue version and India day; the day comes from
  `dayOf(at, "Asia/Kolkata")` without a round trip, and a test keeps it equal to `app_today()`. The three snapshot
  queries run in one repeatable-read transaction. Products are ordered by uuid (equal to demo-id order).
- A visible product whose category or age range was cleared after publishing is left out of the snapshot, and its
  page returns null; so is a page without an approved profile or an active route. Visibility itself does not check
  these, so a `rules_v2` migration should add them to `product_visible_at` (finding for a later task).
- Photo URLs are `/img/<asset id>`; the storage key never leaves the server.
- Reader tests (`backend/test/parity/readers.spec.ts`) include plan 5.4 step A (snapshot equality with the demo at the
  three instants, which also proves visibility parity). Breaks that fail them: no paise conversion, dropped
  `sponsored_until`, expired evidence in the snapshot or on the page, a page that ignores visibility, a cache that
  ignores the day. The demo data has no visible product with an expired record, so one test adds one.
- `npm -w backend run perf:snapshot -- --count 5000` (`backend/scripts/scale-synthetic.ts`) does the EXPLAIN step. It
  repeats the synthetic generator with renamed ids (`syn-c2-001`, ...) to 5,102 products, and detects per-product
  scans with `pg_stat_user_tables`, because the scans inside the rule functions do not appear in EXPLAIN.
- First run at 5,052 loaded products (3,844 visible): median 522 ms, over budget; no per-product full scans. The cost
  was the claim regexes running per product. Applied step 4.6.4: migration `0017_rules_v2.sql` stores
  `product.asserted_claims` (kept by a `BEFORE` trigger on `product` and a profile trigger that writes the product only
  when its claims change), and `product_visible_at` / `missing_evidence_at` read the column. The patterns now live
  once, in `claims_in_texts()`; `asserted_claims(pid)` computes from the current rows and a schema test keeps the
  stored column equal to it. The column is excluded from the CDN purge comparison (it is derived). Second run:
  median 47 ms. PASS. Report: `docs/perf/snapshot-5000.txt`.

**Build decisions taken during T10 (2026-12-10, overrule any):**

- `apps/demo/scripts/ranking-cases.ts` exports `makeRankingCases(base)`; `RANKING_CASES` is that at today, so
  `test:ranking` is unchanged (all hard checks still pass).
- `backend/test/parity/search-parity.spec.ts` runs every ranking case at T0 + 0, 10 and 26 days. The demo side uses
  `makeSeed(T0)` with its own `ops`; the Postgres side reads `readSnapshot` and the settings from `ops_setting` (model
  off on both, as in `ranking-eval`). Production ranks over uuids, so the Postgres side does too, and only its outcome
  is renamed back to demo ids before the comparison. Step A (snapshot ids) is compared first. Result: 0 differences.
- On a difference the test writes `backend/parity-report.json` (git-ignored) and
  `npx tsx backend/scripts/parity-report.ts backend/parity-report.json` prints the table, step A first.
- Mutation checks (plan 5.6): breaks 1 to 4 fail the case comparison. Break 5 (`localeCompare` tie-break) changes no
  result with today's ids: lowercase demo ids and lowercase uuids sort the same under both orders. A dedicated test
  pins `compareIds` to Postgres byte order (`COLLATE "C"`) on ids where the two orders disagree; break 5 fails it.

**Build decisions taken during T11 (2026-12-10, overrule any):**

- The backend is a Next.js 16.4.6 app (route handlers only in M1). `backend/package.json` pins `next` to exactly
  `16.4.6`: with a range, npm hoisted 16.5.1 for the demo as well. React and TypeScript resolve to the same single
  copies as before.
- `src/config.ts`: zod-validated settings (`WFK_ENV`, `DATABASE_URL`, pool size, statement timeout, `APP_VERSION`,
  `ANTHROPIC_API_KEY`, `IP_HASH_KEY`, `DEVICE_HASH_KEY`, `S3_ENDPOINT`, `CLOUDFLARE_API_TOKEN`). A secret can come from
  `<NAME>_FILE` (Docker secrets, 10.5). Errors name the setting, never the value. The hash keys are required in staging
  and production; dev and ci use a fixed dev-only key, which staging and production refuse. No model key means the
  model is off. `startupCheck` is plan 4.7 layer 3; the brand side mirrors the trigger (synthetic flag or a reserved
  test host).
- `src/startup.ts` (`boot`, `bootOrExit`) runs config, runtime and startup check; `instrumentation.ts` calls it when
  the web server starts, `scripts/check-startup.ts` (`npm -w backend run check:startup`) for deploys and the test of
  plan 4.7 step 7. The worker and later CLIs call `bootOrExit` too.
- `src/log.ts`: one logger. Fields are flat; a string is kept only if it looks like an id, code or path (no spaces,
  at most 80 characters) and its field name does not suggest a body, text, query, cookie or secret; paths lose their
  query string; registered secret values are always redacted; errors log name, code and file:line frames, never the
  message. Limit: a single word without spaces under a neutral field name is not recognised as text, so the
  `test:privacy` canary suite (T20) remains the gate for hard constraint 1.
- `src/http.ts`: error format of 6.1 (plus `method_not_allowed` 405 for 11.6) and the `route()` wrapper (request id,
  `nosniff`, `X-WFK-Env: staging`, one access line, plain 500 on a throw). `src/runtime.ts` holds config, pool and
  egress per process (on `globalThis` for `next dev`).
- `src/providers.ts` + `src/egress.ts`: hosts `api.anthropic.com`, `api.cloudflare.com` and the configured object
  storage host (http allowed for it outside production only). Redirects and URL credentials are refused.
  `providers.md` now exists at the root with the 10.6 table and a "Backend egress hosts" column; T22 completes it.
- Tests: `npm run test:api` (unit tests in `backend/test/unit`, route and startup tests in `backend/test/api`, run
  in-process). Breaks that fail them: logger ignoring field names, logger printing error messages, egress skipping
  the host check, startup skipping the synthetic count, the wrapper logging the full URL, a provider host missing
  from `providers.md`. Plan 2.3's import rule is `test/unit/imports.spec.ts`.
- `npm -w backend run build` produces `.next/standalone/backend/server.js`; `start` runs it (`next start` does not
  apply to standalone output). Next copies `backend/.env` into `.next/standalone`, so T18's image build must keep
  `.env*` out of the Docker build context.

**Build decisions taken during T12 (2026-12-10, overrule any):**

- Ports in `packages/core/src/ports.ts`: `CapStore`, `SpendStore` (with `SpendState`, `SpendAlertRaised`),
  `EventSink` (`redirect` returns the event id for the click parameter of 6.7) and `SlotModel<Signal>`; the abort
  signal is a type parameter because core uses no platform types (the backend uses `SlotModel<AbortSignal>`).
- `backend/src/stores/`: `pgCapStore`, `pgSpendStore`, `pgEventSink`, `cachedOpsSettings` (10 s). Each takes a `Db`,
  so T13 passes its transaction to put all of step 10's writes in one transaction.
- `openChat` loads a chat only when it exists and belongs to the caller's session; otherwise it starts a new chat
  with a server-issued id (`c_` + 128 bits). A client-chosen id is never adopted. `countTurn` also counts the
  session's `turn_count`; taps never decrease a count.
- `SpendStore.add` raises each alert once per period (the unique key on `spend_alert` decides under concurrency),
  several at once when one call crosses more than one threshold, and sets `ops_setting.llm_disabled` at 100% of
  either cap, as the demo's `recordSpend` does. It stays off until an admin turns it back on.
- `backend/src/session.ts`: `wfk_sid` (30 days) and `wfk_dev` (1 year), `HttpOnly; Secure; SameSite=Lax; Path=/`; a
  malformed cookie is replaced. Only `device_hash` and `ip_hash` are kept; the IP salt is `HMAC(IP_HASH_KEY,
  "ip-salt:<IST day>")`. With no `CF-Connecting-IP` header every request shares one IP bucket (dev only; Caddy
  admits Cloudflare traffic only in staging and production).
- `backend/src/rate-limit.ts`: the in-process per-IP limit (30 per 10 minutes, at most 50,000 keys kept).
- Tests: `test/api/stores.spec.ts`, `test/unit/session.spec.ts`, `test/unit/rate-limit.spec.ts`. Breaks that fail
  them: loading another session's chat, negative taps, an alert raised twice, 100% leaving the model on, an IP salt
  that does not change daily. The cap behaviour seen through the API is tested in T13.

**Build decisions taken during T13 (2026-12-10, overrule any):**

- Core gained `validate.ts` (`validateSlots`, `validateAct`: vocabulary values and exact shapes only; `text` and
  `profile` acts refused, `multi` at most 12 and not nested), `model-request.ts` (model id, limits and the frozen
  system prompt, moved out of the demo's `/api/parse` route so both send the same request) and `llmCostAt(tin, tout,
  usdInrRate)` (finding F27; the demo's `llmCost` keeps its fixed rate). The demo route imports the prompt from core;
  its behaviour is unchanged.
- `backend/src/turn/` holds the endpoint: `request.ts` (strict zod body, 16 KB limit, text at most 2,000 bytes),
  `handle.ts` (steps 1-11 of 6.2), `respond.ts` (the allowlist). `app/api/chat/turn/route.ts` only wraps it.
- Model off (no key, `PARSER_MODEL_ENABLED` not `1`, `llm_disabled`, or a cap reached) means rules only: the turn
  sets `llmDisabled`, so core's simulated model is never used in the backend. A call is made only when the rules need
  it and today's and this month's spend plus the worst case of one call (1,500 in / 400 out tokens at
  `usd_inr_rate`) stay under the caps. Failed calls charge nothing. Spend alerts are logged as `spend_alert`; the
  worker emails them (T17).
- `src/model/haiku.ts` sends the demo's request through the egress fetch, with the turn's 2 s abort signal. Failure
  reasons are fixed codes (`timeout`, `provider_rate_limit`, `provider_auth`, `provider_error_<status>`,
  `stop_<reason>`, `no_answer`, `bad_answer`, `error`); the log line is `model_call { ok, reason, ms, tokensIn,
  tokensOut }`.
- Card fields (name, brand, price, price date, photo URL) are read per turn for the cards shown only, through
  `product_visible_at`, so the snapshot (and the parity test) is unchanged and a product hidden since the snapshot
  loses its card. `shown` ids that are not in the snapshot are dropped, so nothing the client sent is echoed back.
- A pill turn counts one tap however many pills it applies; a typed turn with picked pills counts one per pill (both
  as core counts them). Typed turns only are limited per IP.
- Tests: `test/api/turn.spec.ts` (happy paths, every cap, bad bodies, the model with a stub: what it is asked, its
  text never reaching the parent, failures, spend pre-check, alerts and the switch-off) and `test/unit/haiku.spec.ts`
  (request shape and failure mapping with a fake fetch). Breaks that fail them: turn internals in the response, no
  spend pre-check, device cap ignored, no per-IP limit, failed calls charged, extra data sent to the model.
- Gaps found, left for a decision: core's pill-tap cap is the constant 40, so `ops_setting.pill_tap_cap` is not read
  yet (same value today); and model failures are logged, not yet counted in `metrics_daily` (T15 builds the metrics
  views).

**Build decisions taken during T14 (2026-12-10, overrule any):**

- `GET /api/products/:id` uses `pgProductReader`; a 404 is `no-store` (only pages are cached), so publishing a
  product never waits for a cached 404 to expire.
- `GET /img/:assetId` serves an asset only if its kind is `photo`, its MIME type is an image type, and it is the
  photo of a product visible now; anything else is 404 before storage is touched. No object storage configured
  gives 503.
- Object storage is read through `src/storage.ts`: SigV4-signed path-style GETs sent through the egress fetch (no
  AWS SDK, so storage traffic stays inside the allowlist). The signer reproduces AWS's documented GET Object example.
  New settings: `S3_BUCKET`, `S3_REGION` (default `us-east-1`), `S3_ACCESS_KEY`, `S3_SECRET_KEY` (secrets, also as
  `_FILE`), required when `S3_ENDPOINT` is set.
- `GET /api/meta` reads the vocabulary from the database tables (bands with month ranges, caps, categories,
  interests, occasions), the two result limits and the catalogue version.
- The runtime has a clock (`runtime.clock`); every route reads "now" from it, so tests run at the fixed T0.
- Tests: `test/api/catalogue-routes.spec.ts`, `test/unit/storage.spec.ts`. Breaks that fail them: `/img` without
  the visibility check, cacheable 404s. Expiring the record a product's claim needs hides both its page and its
  photo; an expired record the product does not need only loses its line.

**Build decisions taken during T15 (2026-12-10, overrule any):**

- `GET /out/:id` (`src/out/handle.ts`) reads only `pos`, `src`, `c`, `s`, `sp`. The session is the `wfk_sid` cookie
  only if that session exists (a click never creates one, so a cookieless click stores no session); the chat id is
  kept only if that chat belongs to the same session, so nobody can add clicks to another person's chat. Slots go
  through `validateSlots` (`{}` when invalid, more than 2 KB, or a wishlist click). The sponsored flag needs `sp=1`
  and `sponsored_until >= app_today`. The destination is the stored URL; a `click_param` in `terms` is used only if it
  is a plain name (letters, digits, `_`). A product that is not visible or has no active route gets a small
  `noindex` "Link not available" page, 404, and no event.
- Migration `0018_metrics_v2.sql`: view `redirect_counted` (a click from the same session on the same product within
  10 s of an earlier one is left out, rows kept), used by `metrics_daily` and `metrics_product`; `metrics_daily`
  gains `clicks_without_session`; index on `(session_id, product_id, at)`.
- Turn counters (`src/stores/turn-metrics.ts`) are added to `metrics_daily_rollup` in the turn's transaction:
  rules turns, model turns, typed turns with nothing parsed, searches with no match, failed model calls. This closes
  the T13 gap. Its other columns (chats, clicks) are filled by the retention job before old rows are removed (T17).
- `EventSink.redirect` takes an optional `at` so the click time comes from the runtime clock.
- Access lines name the route only (`ctx`), not the path, so product ids are not logged (plan 7.4).
- Tests: `test/api/out.spec.ts`, including the metrics views against the demo's `chatMetrics` on the same data.
  Breaks that fail them: destination taken from the query, another session's chat adopted, sponsored flag trusted
  from the client, slots kept on a wishlist click.

**Build decisions taken during T16 (2026-12-10, overrule any):**

- Core `csv.ts` gained `validateProductRows(text, ctx)`, `validateSalesRows(text, ctx)`, `productsToCsv`,
  `unguardCell`, `rupeesToPaise`/`paiseToRupees` (string arithmetic, no floats) and the header constants. The export
  guard now covers tab and carriage return (F13) and quotes a cell containing a carriage return. The demo's
  `parseSalesCsv` is unchanged.
- Error messages are fixed text per code and never repeat a cell's value. Codes added to the 8.2 list:
  `missing_value` (empty brand, name or order ref), `bad_interests` (more than 10, or repeated), `wrong_column_count`
  (a row with a different number of cells from the header), and for sales `unknown_product`,
  `product_brand_mismatch`, `bad_amount`, `duplicate_order_ref`.
- **Deviation from 8.1:** `age_max_months` may be up to 180, not 179. The catalogue already uses 180 as the open
  top end ("ages 6+" is 72-180), and core's band overlap treats max as inclusive; with 179 an unedited export would
  not re-import. 180 is above every band, so no result changes.
- The import accepts the export header (with `status`) as well as the 16-column one, and ignores `status`. Brand is
  exported as its id, so names that two brands share never block a re-import. Rows are exported ordered by id.
- `backend/src/csv/products.ts` applies a file in one transaction and touches only rows whose values or interests
  really differ (compared with a SELECT first, because an UPDATE matching no row still bumps the catalogue version).
  A round trip of the demo catalogue gives identical bytes and the same catalogue version.
- `backend/src/csv/sales.ts` writes sales as paise; the unique `(brand_id, order_ref)` key stays the last guard.
- `test:csv` runs `packages/core/test/csv.spec.ts` and `backend/test/csv/*.spec.ts`. Breaks that fail them: partial
  writes, no tab/CR guard, no unguard on import, no host check, a cell value in an error message.
- The `csv.import` and `sales.import` jobs, `import_run` bookkeeping and the CLI scripts need the worker, so they
  are built with T17.

**Build decisions taken during T17 (2026-12-10, overrule any):**

- pg-boss 12.41.0 (pinned exactly). It needs Node 22.12 or later, so the backend's `engines` is now `>=22.12`.
- `backend/worker/index.ts` boots like the web app (config, startup check), then starts pg-boss with its own small
  pool (`application_name` `wfk-worker-boss`). `worker/setup.ts` creates the queues and schedules; `worker/jobs/*`
  are thin wrappers; the work lives in `src/jobs/*`. `npm run worker` starts it (`tsx`).
- Schedules (India time): `catalogue.sweep` 01:00, `retention.purge` 02:00 (both `missed: 'once'`, so a night missed
  during a deploy still runs), `cdn.purge` every 30 s (pg-boss second precision). Retries with backoff per queue
  (`worker/queues.ts`).
- `cdn.purge` claims up to 300 outbox rows with `FOR UPDATE SKIP LOCKED` and holds them while Cloudflare is called,
  so a failed call leaves every row for the retry and two workers never purge the same row. URLs per product: its
  page and its current photo. With no CDN configured (dev, ci) the rows are only cleared. New settings
  `CLOUDFLARE_ZONE_ID` and `PUBLIC_ORIGIN`, required when `CLOUDFLARE_API_TOKEN` is set.
- `catalogue.sweep` calls `sweep_catalogue_at(now)`; suspending more than 10% of published products logs
  `sweep_alert`.
- `retention.purge` first copies each old day's chats, chats with a click and counted clicks into
  `metrics_daily_rollup` (GREATEST, so a rerun after the rows are gone keeps the numbers), then deletes `chat`,
  `session` (when no chat remains) and `guest_device_day` rows from before the 30-day cutoff (whole IST days).
  `redirect_event` rows are kept; their `chat_id` becomes NULL.
- Imports: `queueImport` (used by the CLI now and by M2's admin screen later) refuses files over 2 MB, stores the
  file at `imports/<uuid>.csv`, inserts `import_run` and an `audit_log` row, and sends a job holding the run id only.
  `--by` is linked to a staff `app_user` when one exists; M1 has no sign-in, so the email is always kept in
  `audit_log.after`. The job marks the run `running`, then `done` with `rows_ok` or `failed` with the errors; a file
  that is missing, not UTF-8, or refused by the database (for example the synthetic guard) gets one fixed error.
- Object storage gained `put` (SigV4 with the body's SHA-256). CLI: `npm run csv:import -- --file f.csv --by email`,
  `npm run sales:import -- ...`, `npm run csv:export -- --out f.csv`.
- **Not built (needs Q9):** alert emails. `spend_alert` and `sweep_alert` are logged and `spend_alert` rows are stored;
  emailing them waits for the client's email provider.
- Tests: `test/worker/jobs.spec.ts` (each job, plus one import through a real pg-boss instance), `test/unit/cdn.spec.ts`.
  Breaks that fail them: outbox rows cleared before the CDN call succeeds, no rollup before delete, no 30-day
  cutoff, file contents in the job data.

**Build decisions taken during T18 to T20 (2026-12-10, overrule any):**

- Images: `docker/web.Dockerfile` (Next standalone output, runs as `node`, port 3100, health check on `/api/health`),
  `docker/worker.Dockerfile` (runs `tsx`, so `tsx` moved to the backend's dependencies; the same image runs
  migrations and the CSV commands), `docker/backup.Dockerfile` with `docker/backup.sh` (nightly `pg_dump -Fc` to
  `backups/` in object storage at 02:00 IST, optional server-side encryption and heartbeat URL, `BACKUP_NOW=1` runs
  once). The web build fails if `sk-ant` appears in the built output. Names: `<registry>/wfk-{web,worker,backup}:<tag>`;
  CI uses `ghcr.io/<owner, lower case>/wfk-*:<sha>`.
- Secrets are files under `/etc/wfk/secrets` mounted as Compose secrets; every setting also reads `<NAME>_FILE`
  (`DATABASE_URL_FILE` in `scripts/db.ts` too). An empty value means unset, because Compose passes empty strings for
  unset variables. Postgres gets its own `postgres_password` secret.
- Caddy accepts requests from Cloudflare's published ranges only (`docker/cloudflare-ips.caddy`, regenerated by
  `docker/refresh-cloudflare-ips.sh`), sets HSTS, nosniff, Referrer-Policy and a `default-src 'none'` CSP, caps bodies
  at 3 MB, and its JSON access log drops the query string, every request header, the client address, TLS details and
  response headers. Postgres runs with `log_parameter_max_length=0` and `log_parameter_max_length_on_error=0`.
- Dev Compose: one file, `docker compose -f docker/compose.dev.yml --profile dev up` (the plan said two files). Without
  the profile it starts only Postgres, as before, so existing dev setups are unchanged. The profile adds MinIO (bucket
  `wfk-dev`), the web app with migrations, and the worker with file watching.
- **Not verified on this machine:** the three image builds and a Caddyfile validation. Docker Hub pulls time out in
  the local Docker daemon. The CI `images` job is the first real build; the `compose up` acceptance check moves to the
  staging run (T23). Both Compose files pass `docker compose config`; `backup.sh` passes shellcheck.
- CI (`.github/workflows/ci.yml`): one `test` job (Postgres 16 service; type checks, demo suites and build, core,
  migrations with checksums, codegen with a diff check, schema, parity, api, csv, privacy, security, backend build
  with the key grep; parity report uploaded on failure) and an `images` job that builds all three images with the
  GitHub Actions cache and pushes to GHCR only on a push to `main`. Passes actionlint. A migrate-then-codegen run on
  a fresh database gave identical types.
- SSRF guard: `core/src/ssrf.ts` exports `isAllowedTarget(url, resolvedIps)`, `isPublicAddress`, `checkAndPin`
  (resolve once, connect to the returned address) and `checkRedirect` (each hop through the full check). IPv4 forms
  (decimal, hex, octal, short) are normalised by the WHATWG URL parser first. Every resolved address must be public;
  the blocked list is the IANA special-purpose ranges, plus for IPv6: loopback, unspecified, unique and link local,
  multicast, documentation, and mapped, NAT64 and 6to4 forms judged by the IPv4 inside. Only the default ports.
- `/out` now answers 405 with `Allow: GET` to other methods, explicitly, and records nothing.
- CSV: inside quotes a carriage return is data (so a guarded `'\r` cell round-trips), and product cells drop spaces
  only, not tabs or line breaks, so an export re-imports byte for byte.
- Privacy suite (`test/privacy/canary.spec.ts`): rules turns, model turns, a model failure, a model that throws with
  the text in its error, cap overruns, invalid bodies, the canary in cookies and headers, three click-outs, and every
  worker job; then no hit in any row of any table in any schema (pg-boss included), in captured log lines, in console
  or raw stdout/stderr writes, or in any response (body, headers, cookies). Breaks that fail it: the route logging the
  request body, the handler logging the text under an innocent key, `console.error(err)` on a throw, the response
  echoing the input. There is no error-report service in M1 (the logger is the only transport). Caddy's log is checked
  by configuration until the Compose variant runs in CI.
- Security suite (`test/security/*`): the SSRF table of 11.6 (breaks that fail it: only the first address checked,
  credentials allowed, mapped IPv6 trusted, CGNAT not blocked, resolving twice), `/out` destination parameters and
  405, the CSV formula round trip, the Caddy headers and log filter, and the key grep over any built client bundle.

**Build decisions taken during T21 to T23 (2026-12-10, overrule any):**

- Load test: `backend/test/load/chat.js` (k6) follows 11.8: per session a typed turn, two pill turns, a typed turn, a
  product page and a click-out, 3 to 8 s apart; about 15% of typed turns use words only the model reads. Each virtual
  user sends its own `cf-connecting-ip`, so it runs against the web container directly (Caddy accepts Cloudflare
  only). Thresholds: no failed request, no unexpected status, rules-only p95 at most 800 ms (PROVISIONAL, Q6). "Try" pills are sent as
  typed text, as the app does. Steps and the bump loop: `docs/runbooks/load-test.md`.
- New setting `PARSER_MODEL_SIMULATED=1` (refused in production): a stand-in model that waits 400 ms, answers one
  fixed slot set and records zero tokens, so a long run cannot reach the spend cap.
- The catalogue reader now shares one rebuild among the turns that arrive while it runs, and logs `snapshot_built`
  with the version and time taken. Before this, every waiting turn rebuilt the same version, which broke the "once per
  bump per process" target under load. Test: 20 concurrent reads, one build (breaking the sharing fails it).
- Laptop dry run (not production size): 50 users for 3 minutes with a bump every 60 s, 1,808 requests, 0 errors,
  rules-only p95 15 ms, 3 bumps and 3 rebuilds. The B1 numbers must come from staging.
- `providers.md` gained GitHub's container registry, Let's Encrypt (Caddy's certificates; Caddy is pinned to it with
  `cert_issuer acme`), Docker Hub and the npm registry, and the heartbeat row now names the backup and disk pings.
- Runbooks in `docs/runbooks/`: `deploy.md` (first time, every deploy, rollback, routine jobs, staging), `secrets.md`
  (each file, how to make it, rotation one by one), `restore-drill.md` with `restore-log.md`, and `load-test.md`.
  The first-certificate step through Cloudflare (Full first, then Full (strict)) is written but not yet tried on the
  real zone; the runbook says so.
- `scripts/restore-drill.sh` needs only Docker: it downloads the newest dump with the backup image, restores it into a
  throwaway Postgres on a private network, checks the applied migrations against the release's files, row counts in
  the catalogue tables, `catalogue_state` and `deployment_env`, prints a row for the log, and cleans up. `--dump FILE`
  skips the download. Tried locally on a demo-loaded dump (pass), the empty dev database (fails on rows) and with an
  extra migration file (fails on migrations).
- **Not done (needs the client):** the staging deploy, the restore drill by a second person, the load test on staging,
  and the M1 acceptance run. `docs/acceptance/m1-acceptance.md` holds every 11.9 row with its staging check and the
  automated test that already covers it; three rows have no automated check yet and are marked staging only.

**Decisions applied on 2026-12-14 (Phase 0 after M1; the owner's answers to Q1 to Q9 are fixed):**

- Q3: already true in the code. Two `new Date()` fallbacks (`handleTurn`, core `runTurnWith`) were removed so every
  caller passes the instant; guard tests: `rules.spec.ts` (only the now() wrappers read the clock) and
  `test/unit/clock-reads.spec.ts`.
- Q4: `0011` already defaults `sponsored_on` to false, so no `0019_sponsored_default_off.sql` was added (the owner
  chose to skip it). Startup logs `sponsoredOn`; the parity test sets the flag explicitly on both sides.
- Q5: built (finding F24).
- Q6: 50 concurrent sessions and p95 800 ms stay PROVISIONAL until the client sends the Schedule B1 text.
- Q7: `providers.md` records Anthropic's standard API retention as 30 days (the longer of two statements on
  Anthropic's own pages) and lists the conflict, the processing region and zero data retention as open items A1 to
  A3. Draft notice: `docs/legal-drafts/privacy-notice-model-provider.md`. Zero retention is not claimed anywhere.
- New migrations: `0019_consent_withdrawal.sql` (F33), `0020_drop_app_user_name.sql` (F34).
- PD13 built: `npm -w backend run db:dump-schema` (`--check` in CI). `docs/docs/schema.sql` is now generated; the old
  hand-written design file is replaced, and its explanations live in `docs/docs/02-database.md` and the migrations.

### 14.2 Decisions taken by the planner (overrule any)

| # | Decision | Reason |
| --- | --- | --- |
| PD1 | The demo moves to `apps/demo`; backend at `backend/`; core at `packages/core` | A demo at the root would make its Next.js `tsconfig` include `backend/` and `packages/` sources. |
| PD2 | Catalogue snapshot: visibility in SQL, other filters and everything after in core (3.2) | Keeps core synchronous and identical in both apps. Q2. |
| PD3 | "Today" is the IST day via `app_today()`; demo keeps UTC; parity runs at 12:00 IST | Q3. Changing the demo to IST would change its seed and test dates. |
| PD4 | Staleness counts whole IST calendar days (`<= 30`), not a 30-day timestamp window | Matches the demo and lets the snapshot live for a day. |
| PD5 | Core works in rupees; database in paise; readers and writers convert | Zero churn in core; paise remains the stored truth. |
| PD6 | Tie-break by ordinal string compare; loader assigns order-preserving uuids | Makes tie order identical across string ids and uuids. |
| PD7 | SQL is the single authority for gate and visibility in production; TypeScript copy is demo-only; gate parity and pattern tests keep them equal | Satisfies D28 without making production depend on the demo's code path. |
| PD8 | Claim lint in production reads the latest approved profile; demo behaviour left as is; parity data has no drafts on published products | The schema's versioning is right for production; changing the demo is not needed for M1. |
| PD9 | `slots_are_coded` checks value shapes, not only keys; vocabulary membership checked in the app | Closes the free-text smuggling gap (F2) while staying an IMMUTABLE CHECK. |
| PD10 | `/api/parse` is not exposed in production; the model call happens inside the turn endpoint | Server keeps control of caps, spend and validation; the browser never orchestrates model calls. |
| PD11 | New tables and columns: `deployment_env`, `feature_flag`, `cdn_purge_outbox`, `import_run`, `metrics_daily_rollup`, `brand.synthetic`, `product.synthetic`, `product.legacy_ref`, `chat.typed_count`, `chat.tap_count`, `ops_setting.pill_tap_cap`, `ops_setting.usd_inr_rate`, `product_status_log.reason`; drop `purchase_route.sponsored` | Each is needed by a mechanism in this plan; none adds vocabulary. |
| PD12 | Product photos served publicly via `/img/:assetId` for visible products only; evidence and letters by signed URL only | Photos must be cacheable; documents must not be public. A7. |
| PD13 | After M1, `docs/docs/schema.sql` is a generated dump checked in CI | One source of truth (the migrations). |
| PD14 | Vitest for new core and backend tests; existing `tsx` scripts unchanged | Needs fixtures, setup and teardown for databases; existing suites keep their commands. |
| PD15 | Demo test scripts stay in `apps/demo/scripts` | Two smoke tests read demo files by path. |
| PD16 | CSV import is all-or-nothing per file | A half-applied catalogue file is harder to fix than a rejected one. |
| PD17 | Device cap keyed by an HMAC of a random device cookie; IP hash salted per IST day | No fingerprinting; caps work without storing raw identifiers. |
| PD18 | Session, chat and device-day rows deleted after 30 days, after rolling up counts | Minimal retention; metrics survive without ids. |
| PD19 | One web and one worker container in M1 (A6) | One VPS; in-process caches and per-IP limiter are then correct. |

---

## 15. Findings

Found while planning. Not fixed. File references are to the current tree.

| # | Finding | Where |
| --- | --- | --- |
| F1 | The brief says the gate has "9 vs 8" checks. The demo has 10 (`publishGate` in `lib/gate.ts`) and SQL has 11 (`publish_gate` adds `category`). `02-database.md` still says 9 and 8; `04-ranking-and-gate.md` and How it works say ten (correct for the demo). | `docs/docs/02-database.md` "Evidence rule in SQL" and "Known difference" |
| F2 | `slots_are_coded()` checks keys and total size only. A value such as `{"category": "<free text>"}` under 1 KB passes, so raw text could be stored in `history_entry` or `redirect_event`. | `schema.sql` lines 70-78 |
| F3 | The demo's claim lint reads the current profile whatever its state (`d.profiles[p.id]`), so draft text counts. SQL reads only the latest approved version. | `lib/gate.ts` `visibility`, `publishGate`; `schema.sql` `asserted_claims` |
| F4 | SQL `asserted_claims` joins all text fields with spaces before matching, so a phrase can match across two fields; the JS version checks each field. The SQL developmental pattern has no closing `\y`; the JS one has `\b`. | `schema.sql` lines 536-541; `lib/gate.ts` `DEV_RE` |
| F5 | "Today" differs: the demo uses the UTC date (`toISOString`), SQL uses `current_date` in the server's time zone. Staleness differs: demo counts whole days between date strings (`> 30`), SQL compares timestamps (`now() - 30 days`), so they can disagree on the boundary day. | `lib/gate.ts` `todayOf`, `visibility`; `schema.sql` `product_visible` |
| F6 | `runTurn` accepts a `now` argument but `search`, `visibility` and `certSearch` ignore it and read `Date.now()` plus the demo offset. Only the history entry uses `now`. | `lib/chat.ts` line 282; `lib/gate.ts` `nowOf` |
| F7 | Catalogue version bump triggers cover only `product`, `evidence`, `purchase_route`, `reason_line`. Changes to `brand_authorisation`, `editorial_profile`, `product_interest`, `product_occasion`, `brand`, `asset` and `ops_setting` (limits, sponsored switch) also change results but do not bump, so caches keyed on the version go stale. | `schema.sql` lines 508-515 |
| F8 | Wishlists: the demo's share code encodes product ids (`encodeWishlist`); the schema's `share_code` is a random token that "carries no data". `02-database.md` lists wishlists as "not designed yet", yet the schema has `wishlist` and `wishlist_item`. | `lib/wishlist.ts`; `schema.sql` lines 296-308; `02-database.md` last section |
| F9 | Sponsored placement is described three ways: `02-database.md` "not designed yet"; `purchase_route.sponsored` "reserved; sponsored placement is out of scope"; but `product.sponsored_until`, `ops_setting.sponsored_on` (default true) and the demo's slot exist. Two sponsored fields exist. | `schema.sql` lines 158, 275, 419 |
| F10 | `docs/scripts/schema-check.mjs` prints `BAD` or `ERR` but always exits 0, so it cannot fail CI. Its header says to run `scripts/schema-check.mjs` but the file is in `docs/scripts/`. It needs `@electric-sql/pglite`, which is not in `package.json`. | `docs/scripts/schema-check.mjs` |
| F11 | The search query in `02-database.md` has no personalisable filter and no sponsored handling, though the demo's `search` has both. | `02-database.md` "Search query" |
| F12 | The demo's product CSV export has 9 columns (`id,name,brand,price_inr,age_min_months,age_max_months,category,status,source_url`); the contract in `02-database.md` has 16 and no `status`. | `app/admin/csv/page.tsx` line 44 |
| F13 | `toCsv` does not prefix cells starting with a tab or carriage return (OWASP lists both), and its `'` prefix is not removed on import, so a round trip changes text starting with `-`. | `lib/csv.ts` `toCsv` |
| F14 | The demo's SSRF guard is a host string-prefix check. It misses `172.16.0.0/12`, `0.0.0.0`, `100.64.0.0/10`, decimal/hex/octal IPv4, IPv6-mapped and unique-local addresses, and DNS names that resolve to private addresses (the doc says production resolves DNS). | `lib/scraper.ts` line 111 |
| F15 | Views `product_visible` and `evidence_current` use `SELECT p.*` / `SELECT *`; Postgres freezes the column list at creation, so a later `product` column is silently missing from the view until it is recreated. | `schema.sql` lines 260-262, 602-610 |
| F16 | Editing a published product's copy to add a claim does not re-run the gate (the trigger fires only on status changes). The product is hidden by `product_visible` and later suspended by the sweep, so parents are protected, but the curator gets no error at edit time. | `schema.sql` lines 583-596 |
| F17 | `chat` has one `turn_count`; the demo distinguishes typed turns (cap 5/10) from pill taps (cap 40), so the schema cannot enforce both caps. | `schema.sql` lines 344-349; `lib/chat.ts` |
| F18 | No index on `redirect_event (chat_id)` or `(product_id)` for the metrics queries. | `schema.sql` line 388 |
| F19 | No index on `brand_authorisation (brand_id, expires_on)`, used per product by visibility, the gate and the sweep. | `schema.sql` lines 128-137 |
| F20 | `product_visible` calls the plpgsql `missing_evidence` (which runs `asserted_claims` with regexes) for every product row; cost at thousands of products is unmeasured. | `schema.sql` line 610 |
| F21 | The demo's `/api/parse` per-IP limiter is in-memory per instance (the code says so), and it trusts the first `x-forwarded-for` value, which a client can set when the route is not behind a proxy that overwrites it. | `app/api/parse/route.ts` lines 38-55, 65 |
| F22 | `Product.emoji` and `Product.color` drive the demo's cards and have no schema column; production cards need photos. | `lib/types.ts` |
| F23 | `ops_setting` has no column for the pill-tap cap (hard-coded 40) or the per-IP limit (hard-coded 30 per 10 min). | `lib/chat.ts`; `app/api/parse/route.ts` |
| F24 | `brand_sales_report.product_id` is our uuid; brands will not know it (Q5). | `schema.sql` lines 378-387 |
| F25 | The demo's click-out appends `e=<event id>` to the brand URL; nothing in the schema says whether production adds a click id or which parameter a brand expects. | `app/out/[id]/page.tsx` |
| F26 | The brief names branch `feature/thoughts-questions`; the work is on `feat/prod-backend`, which is at the same commit. | git |
| F27 | `llmCost` uses a hard-coded exchange rate (Rs 95 per US$); spend caps are in paise in the database but the conversion is in code. | `lib/parser.ts` line 580 |
| F28 | `sweep_catalogue()` writes the suspension reason into `product_status_log.skipped_reason`, a column documented as "required when a stage is skipped (B3)". | `schema.sql` lines 188, 636-637 |
| F29 | `02-database.md` says the slot keys are "`age, category, budget, interests, recipient, occasion`"; `slots_are_coded` and `Slots` also allow `gender` and `personalisable`. | `02-database.md` principle 4 |
| F30 | `docs/CLAUDE.md` says "Node >= 20"; Vercel deprecated Node 20 for new deployments on 2026-10-01. The demo's `engines` should move to `>=22` before the Vercel root change. | `package.json` `engines` |
| F31 | dev-agent-skills is still missing `scripts/session-start.sh` (referenced by `AGENTS.md` Rule S) and, per F3 of the decisions log, `config/CLARIFY-CONFIRM-DETAIL.md`. The setup steps were run by hand this session. | `AGENTS.md` |
| F32 | `ranking-cases.ts` builds its case ids from `makeSyntheticProducts(new Date())`, so the cases depend on the real clock; harmless today, but the parity test needs a fixed base (`makeRankingCases(base)`, section 5.4). | `scripts/ranking-cases.ts` line 46 |
| F33 | `consent_record` withdrawal is an `UPDATE` of `withdrawn_at`; nothing in the schema deletes the user's child profiles when consent is withdrawn (the demo does it in code). | `schema.sql` lines 104-113, 282-289 |
| F34 | `app_user.name` stores the Google display name; nothing in the product needs it. DPDP data minimisation suggests not storing it. | `schema.sql` line 87 |

### 15.1 Findings status after M1

Checked on 2026-12-14 against the code on `feat/prod-backend` (after M1 and the Phase 0 changes of that day), not
assumed. **Fixed** names the file and the test that prove it. Run the tests with a local Postgres 16
(`TEST_DATABASE_URL`).

| # | Status | Proof (file; test) |
| --- | --- | --- |
| F1 | Fixed (docs) | `docs/docs/02-database.md` "Evidence rule in SQL": 11 SQL checks, 10 in the demo; `test:parity` `demo-load.spec.ts` compares the 10 shared keys for every product |
| F2 | Fixed | `0002_vocabulary.sql` `slots_are_coded` checks value shapes, 256 bytes; `test/schema/privacy.spec.ts` "accepts every vocabulary value in every position", free-text rejection cases, "is enforced on every table that stores slots" |
| F3 | Not applicable (by design, PD8) | Production reads the latest approved profile (`rules.spec.ts` "reads only the latest approved profile"); the demo is unchanged and parity compares a draft-profile product with the draft removed (`demo-load.spec.ts`) |
| F4 | Fixed | `0017_rules_v2.sql` `claims_in_texts` matches field by field with the core patterns; `rules.spec.ts` "matches each field on its own", "claims_in_texts uses the patterns from packages/core/src/claims.ts verbatim" |
| F5 | Fixed | `app_today()` (`0004`), staleness in India days (`0017`); `rules.spec.ts` "app_today is the India calendar day", "counts staleness in whole IST days"; `core/test/clock.spec.ts` |
| F6 | Fixed | Core rules take a `Clock` (`gate.ts`), search reads the snapshot's day, `runTurnWith` now requires the instant (Phase 0); `test:parity` at +0/+10/+26 with fixed instants; `test/unit/clock-reads.spec.ts` |
| F7 | Fixed | `0013_catalogue_state.sql` bump triggers on all 11 tables; `test/schema/catalogue-triggers.spec.ts` "a change to %s bumps it" |
| F8 | Fixed (docs) | `02-database.md` "Planned for later milestones": schema wishlists with a random `share_code` (M3); the demo keeps its own |
| F9 | Fixed | `0009_commercial.sql` does not create `purchase_route.sponsored`; `ops_setting.sponsored_on` default false (`0011`); `02-database.md`; `environment.spec.ts` "ops_setting.sponsored_on" |
| F10 | Fixed | `docs/scripts/schema-check.mjs` deleted (Phase 0); all 17 of its checks are assertions in `rules.spec.ts` "publish gate", `privacy.spec.ts` and `catalogue-triggers.spec.ts` |
| F11 | Fixed (docs) | `02-database.md` "Search": snapshot design, personalisable filter and sponsored slot in core |
| F12 | Fixed | `core/src/csv.ts` `PRODUCT_EXPORT_HEADER` (16 columns + `status`); `02-database.md` CSV section; `test/csv/import.spec.ts` "round trip" |
| F13 | Fixed | `core/src/csv.ts` guard covers tab and CR, import unguards; `core/test/csv.spec.ts`; `test/security/http.spec.ts` "CSV formula injection" |
| F14 | Fixed (production) | `core/src/ssrf.ts`; `test/security/ssrf.spec.ts`. The demo's string check in `apps/demo/lib/scraper.ts` stays (demo only; no real fetch) |
| F15 | Fixed (test) | `rules.spec.ts` "whole-row views keep up with their tables" for `product_visible`, `evidence_current`, `editorial_profile_current`, with a probe column proving it can fail (Phase 0) |
| F16 | Left open | Editing a published product's copy to add a claim still does not re-run the gate at edit time. Parents are protected (visibility hides it, the sweep suspends it); the curator-facing error belongs to the M2 product editor (`plans/m2-plan.md`) |
| F17 | Fixed | `0011` `chat.typed_count`, `tap_count`; `test/api/stores.spec.ts` "counts typed turns and taps on the chat and the session, from the database only" |
| F18 | Fixed | `0011` `redirect_by_chat`, `redirect_by_product`; EXPLAIN shows both used at 50,000 rows: `docs/perf/indexes-f18-f19.txt` |
| F19 | Fixed | `0006` `brand_authorisation_current (brand_id, expires_on)`; at 14 rows Postgres correctly prefers a scan, and uses the index when scans are off: `docs/perf/indexes-f18-f19.txt` |
| F20 | Fixed | `0017` stored `product.asserted_claims`; `docs/perf/snapshot-5000.txt` (47 ms median at 5,102 products) |
| F21 | Not applicable to production | Demo `/api/parse` limiter unchanged (demo only). The backend takes the client IP from `CF-Connecting-IP` behind Caddy, which admits Cloudflare only (`docker/Caddyfile`; `test/security/http.spec.ts` "Caddy") |
| F22 | Not applicable to production | Production cards use `/img/:assetId` photos (`test/api/catalogue-routes.spec.ts`); `emoji`/`color` stay demo-only |
| F23 | Left open | `ops_setting.pill_tap_cap` exists (`0011`) but core still uses the constant 40 (`core/src/chat.ts`), and the per-IP limit is a constant. Same values today; threading the setting through core is an M2 ops-settings task (`plans/m2-plan.md`) |
| F24 | Fixed | Decision Q5: `core/src/csv.ts` `validateSalesRows` accepts id or `source_url`; `core/test/csv.spec.ts` "matches a product by its source_url…", `test/csv/import.spec.ts` "matches a product by its source_url (Q5)…" |
| F25 | Fixed | `/out` appends `purchase_route.terms.click_param` when it is a plain name (`src/out/handle.ts`); `test/api/out.spec.ts` |
| F26 | Not applicable | Branch naming in the original brief; work is on `feat/prod-backend` |
| F27 | Fixed | `ops_setting.usd_inr_rate` (`0011`), `llmCostAt` in core, used by `src/turn/handle.ts`; `db-client.spec.ts` (default 95), `test/api/turn.spec.ts` spend pre-check |
| F28 | Fixed | `0006` `product_status_log.reason`; the sweep writes it (`0014`); `rules.spec.ts` "…the sweep suspends it with the reason" |
| F29 | Fixed (docs) | `02-database.md` principle 4 lists all eight slot keys and the value rules |
| F30 | Fixed | `engines` `>=22.12` in root, `apps/demo`, `backend`; `docs/CLAUDE.md`; `test/unit/engines.spec.ts` (Phase 0) |
| F31 | Left open | Outside this repo: dev-agent-skills still has no `scripts/session-start.sh` or `config/CLARIFY-CONFIRM-DETAIL.md`. Nothing in this repo can fix it |
| F32 | Fixed | `apps/demo/scripts/ranking-cases.ts` `makeRankingCases(base)`; `search-parity.spec.ts` uses a fixed base |
| F33 | Fixed | `0019_consent_withdrawal.sql`; `privacy.spec.ts` "withdrawing consent deletes every child profile of that parent, and only theirs" (Phase 0) |
| F34 | Fixed | `0020_drop_app_user_name.sql` drops the column; the demo loader no longer writes a name; `privacy.spec.ts` "app_user stores no display name" (Phase 0) |

Left open on purpose, with the reason: F16 and F23 (M2 work, above), F31 (outside the repo). F13, F14, F20, F21,
F22, F25, F27, F28 and F32, listed in the brief as "leave alone", turned out to be fixed already or not applicable.
