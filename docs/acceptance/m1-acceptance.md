# M1 acceptance (plan 11.9)

One row per "How it works" entry (B2 to B5). M1 has no parent-facing UI, so each check goes through the API or the
database. Later milestones add the UI check in the last column.

**Status (2026-12-10): not yet run on staging.** Staging needs the client's server, domain, bucket and Cloudflare
account (open question Q9). Until then the "Covered locally by" column names the automated test that already checks the
behaviour on every CI run, so the staging pass confirms the deployed system and does not discover the logic for the
first time. Rows marked **staging only** have no automated check yet.

## How to run it

1. Deploy staging with demo data ([deploy.md](../runbooks/deploy.md), "Staging only"). Leave the model off.
2. From the staging server, with `$C` as in deploy.md, send turns to the web container. For example:

   ```sh
   turn() { $C exec -T web node -e '
     const [chatId, text] = process.argv.slice(1);
     fetch("http://127.0.0.1:3100/api/chat/turn", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.7" },
       body: JSON.stringify({ chatId: null, slots: {}, shown: [], event: { kind: "text", text } }) })
       .then((r) => r.text()).then((t) => console.info(t));' _ "$1"; }
   turn "something for a 6 year old"
   ```

   Database checks: `$C exec postgres psql -U wfk -d wfk`.
3. Fill in the "Staging result" column (pass, or what happened) with the date and your name at the bottom.

## Checks

| ID | How it works entry | M1 check on staging | Covered locally by | Staging result | Full UI check |
| --- | --- | --- | --- | --- | --- |
| B2 | Guest discovery and follow-up | turn "something for a 6 year old": cards, plus groups for budget, interests, recipient, gender, occasion, extras | demo `test:golden`, `test:logic`; backend `test:parity` (search parity: backend results equal the demo's) | | UI (Q1) |
| B2 | Pick several pills at once | `act: multi` with budget, two interests, recipient → one turn, one search | `backend/test/api/turn.spec.ts` (multi-pill tap counts one turn) | | UI |
| B2 | Type and tap together | text "under 2000, he loves space" with `acts: [budget 500]` → budget 2000 | `turn.spec.ts` "text plus picked pills in one turn"; demo smoke | | UI |
| B2 | Gender for wording only | same query with boy, girl, none → identical cards | demo `test:golden`; `core/test/validate.spec.ts` | | UI |
| B2 | Price and age filters | funnel counts through the debug-only test hook (not in the API response) | `test:parity` search parity | | UI |
| B2 | No-result response | "music toys for a 4 year old under 500" → budget step; "books under 300 for a 13 year old" → relax pills | `turn.spec.ts` "no match at the budget", "nothing at all: relax pills" | | UI |
| B2 | How many results | 3 for specific, 6 for vague; change `ops_setting.limit_specific` / `limit_vague` → counts change (within 10 s, the settings cache) | `test:parity` search parity (limits); demo smoke | | M2 admin |
| B2 | Gift occasion | "gift for my nephew, 6 years" → occasion group | demo `test:golden`, `test:ranking` | | UI |
| B2 | Non-product questions | "my toddler has tantrums at bedtime" → refusal plus one related pill | demo `test:golden` | | UI |
| B2 | Google login, saved items, history | n/a in M1 | — | n/a | M3 |
| B2 | Child profiles with consent | `child_profiles` flag off in production; an insert into `child_profile` is rejected | `backend/test/schema/privacy.spec.ts` "rejects a child profile while the child_profiles flag is off" | | M3 |
| B2 | Shareable wishlist | n/a in M1 | — | n/a | M3 |
| B2 | Personalised products | "personalised name puzzle for a 4 year old" → only products with a personalisation note | demo `test:golden`, `test:ranking` | | UI |
| B2 | Affiliate disclosure and active route | `GET /api/products/:id`: `route.disclosure` differs by route kind; a product with an inactive route cannot publish (gate) | `backend/test/schema/rules.spec.ts`; `test/parity/readers.spec.ts` | | UI |
| B2 | Redirect event | `GET /out/:id` → 302 to the stored route and one `redirect_event` row | `backend/test/api/out.spec.ts`; `test/security/http.spec.ts` | | M2 admin |
| B2 | CSV import and export | `csv:export`, `csv:import` of the same file: nothing changes, catalogue version unchanged | `backend/test/csv/import.spec.ts` "round trip"; `test/worker/jobs.spec.ts` | | M2 admin |
| B2 | Publish and unpublish | SQL status change → `/api/products/:id` answers 404, a `cdn_purge_outbox` row appears and the worker clears it | `test/schema/catalogue-triggers.spec.ts`; `test/api/catalogue-routes.spec.ts`; `test/worker/jobs.spec.ts` | | M2 admin |
| B3 | Absent or expired evidence | expire the stacker's ISI evidence → gone from search and its page answers 404 | `test/schema/rules.spec.ts` "hides a product once its safety evidence expires"; `test/parity/readers.spec.ts` | | M2 admin |
| B3 | Unsupported certification request | "CE marked toys for a 2 year old" refused; "ISI certified ..." names only products with a record | demo `test:golden`, `test:ranking` | | UI |
| B3 | Required to publish | `SELECT * FROM publish_gate(<Felt fairy wings id>)` lists every check; the photo check fails | `test/parity/demo-load.spec.ts` (every gate check agrees with the demo for every product) | | M2 admin |
| B3 | Thin products | product page omits empty rows; `playSource = type` labelled | `test/api/catalogue-routes.spec.ts` "omits the rows of a thin product" | | UI |
| B3 | Stage skipping with a recorded reason | SQL move with `skipped_reason` → recorded | **staging only** | | M2 admin |
| B4 | Scraper, fixtures, regression | adapter regression runs in CI (core) | n/a until M4 (no scraper code in M1) | n/a | M4 |
| B4 | Changed values need approval | n/a in M1 | — | n/a | M4 |
| B5 | No raw chat stored, provider register, deletion | `test:privacy` passes in CI; `providers.md` complete; the bucket's 30-day lifecycle rule on `backups/` is configured | `test/privacy/canary.spec.ts`; `test/unit/providers.spec.ts` | | M3 (account deletion) |
| Ops | Synthetic test catalogue | staging has it; the production guard refuses synthetic rows | `test/schema/environment.spec.ts`; `test/api/startup.spec.ts`; `test/csv/import.spec.ts` | | — |
| Ops | Same products every time? | `product_impression_day` filling up; the exposure query matches `exposure()` | impressions: `test/api/stores.spec.ts` "upserts impressions per product and day"; the comparison with `exposure()` is **staging only** | | M2 admin |
| Ops | Load (B1) | [load-test.md](../runbooks/load-test.md) PROVISIONAL targets (50 sessions, p95 800 ms; Q6, until the Schedule B1 text) met on staging | laptop dry run only (load-test.md, "Results so far") | | — |
| Ops | Restore drill | a second person runs [restore-drill.md](../runbooks/restore-drill.md) from the page alone; row in restore-log.md | `scripts/restore-drill.sh --dump` tried on a local dump (pass, and fail on a missing migration) | | — |
| Ops | Images and stack | CI `images` job green; `compose up` on the staging server; health green through Cloudflare | not built locally (Docker Hub pulls time out on the development machine) | | — |

## Sign-off

| Date | Run by | Environment | Image tag | Result |
| --- | --- | --- | --- | --- |
