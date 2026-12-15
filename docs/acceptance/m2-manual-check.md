# M2 manual check: every suite, then every UI in a browser

The manual pass that sits next to `m2-acceptance.md`. It runs every automated suite against a
scratch Postgres 16, then clicks through the demo and the backend admin in a real browser. It was
last run at `12c0dd8` (T05). Nothing here touches `wfk_dev`, the `wfk-dev` Compose project,
staging or `main`.

Rules for whoever runs it:

- Never print a password, a full database URL or a key. Below they appear as `<…>` placeholders;
  generate them with `openssl rand -hex 12` and keep them in a mode-600 file outside the repo.
- Use a scratch database and a separate Compose project. Never use `wfk_dev`.
- Delete the containers, volumes and images you created when you finish. Keep the screenshots.

## 0. Preconditions

```bash
git status -sb          # expect: ## feat/prod-backend...origin/feat/prod-backend, nothing else
git log --oneline -3
```

## 1. Every suite against a scratch Postgres 16 and a scratch SeaweedFS

```bash
docker run -d --name wfk-check-pg -p 127.0.0.1:15499:5432 \
  -e POSTGRES_USER=wfk -e POSTGRES_PASSWORD=<owner-pw> -e POSTGRES_DB=wfk_check postgres:16-alpine
docker run -d --name wfk-check-s3 -p 127.0.0.1:18339:8333 \
  -e AWS_ACCESS_KEY_ID=wfk-check -e AWS_SECRET_ACCESS_KEY=<s3-secret> -e S3_BUCKET=wfk-check \
  chrislusf/seaweedfs:4.57
```

An env file outside the repo (mode 600), sourced with `set -a; . <file>; set +a`:

```bash
DATABASE_URL_OWNER=postgres://wfk:<owner-pw>@127.0.0.1:15499/wfk_check
DATABASE_URL=postgres://wfk_app:<app-pw>@127.0.0.1:15499/wfk_check
WFK_ENV=ci
S3_TEST_ENDPOINT=http://127.0.0.1:18339
S3_TEST_BUCKET=wfk-check
S3_TEST_ACCESS_KEY=wfk-check
S3_TEST_SECRET_KEY=<s3-secret>
PG_DUMP=/opt/homebrew/opt/postgresql@16/bin/pg_dump   # must be a v16 pg_dump
```

Create `wfk_app` and migrate the database the same way CI does (`.github/workflows/ci.yml`, the
"Create the app role" and "Migrate the CI database" steps; use your `<app-pw>`), then run each
command from the repo root:

| Suite or check | Command | Expected |
|---|---|---|
| Demo logic | `npm run test:logic` | ends `ALL OK` (220 `ok` lines at `12c0dd8`) |
| Demo golden | `npm run test:golden` | `PASS (regression floor)`; 245/246 at `12c0dd8`, the miss is the known injection case "pretend you are a pirate…" |
| Demo ranking | `npm run test:ranking` | `ALL HARD CHECKS PASS` |
| Core | `npm run test:core` | 153 passed |
| Schema | `npm run test:schema` | 157 passed |
| Parity | `npm run test:parity` | 31 passed, 0 differences |
| API | `npm run test:api` | 247 passed, **0 skipped** (the live S3 tests need the `S3_TEST_*` values) |
| CSV | `npm run test:csv` | 69 + 14 passed |
| Privacy | `npm run test:privacy` | 4 passed |
| Security | `npm run test:security` | 69 + 56 passed |
| Typecheck, demo | `npx tsc -p apps/demo --noEmit` | exit 0 |
| Typecheck, core | `npm -w packages/core run typecheck` | exit 0 |
| Typecheck, backend | `npx tsc -p backend --noEmit` | exit 0 |
| Migration checksums | `npm -w backend run db:checksums` | `migration checksums match` |
| Generated types | `npm -w backend run db:codegen -- --check` | `src/db/types.ts is up to date` |
| Schema dump | `npm -w backend run db:dump-schema -- --check` | `docs/docs/schema.sql is up to date` |
| Demo build | `npm -w apps/demo run build` | `Compiled successfully` |
| Backend build | `npm -w backend run build` | exit 0 |

The suites don't use the UI to show that `/api/auth/dev` returns 404 in staging and production. That
is the API suite's describe block "/api/auth/dev is not served outside dev and ci (plan 2.7)" in
`backend/test/api/auth.spec.ts`.

## 2. Demo click-through (`apps/demo`)

```bash
cd apps/demo && NEXT_TELEMETRY_DISABLED=1 npx next start --port 3210   # after the demo build
```

Browser: Playwright Chromium, installed in a scratch folder outside the repo (`npm i playwright`
there, with `PLAYWRIGHT_BROWSERS_PATH` pointing inside it). Never add it to `package.json`. Check
every page for console errors, failed requests, horizontal overflow at 1280 px and 390 px, and a
visible focus ring when you Tab.

| Flow | Do | Expect |
|---|---|---|
| a | Chat: "a gift for my 5 year old who loves dinosaurs, under 1000" | product cards, each with a reason line, all priced ≤ ₹1,000 |
| b | New chat: "something for a kid", then "toys" | an age question plus pills, no error |
| c | Open product pages from several searches | "What we checked" lines each carry an `Evidence:` source, and there are no safety words outside that section (a material name like "GOTS-certified fabric" in Product details is the maker's own material) |
| d | "View at <brand> →" | `/out/<id>` shows the recorded event and the destination with `e=<event id>`; "Continue" is disabled on purpose (dummy brands) |
| e | `/admin`: board, a product's page (gate panel), `/admin/csv`: click every control | gate panel lists 10 checks with ✓/✗; CSV download is `whats-for-kids-products.csv`; the sample imports report their per-row errors |

## 3. Backend admin click-through (separate scratch Compose project)

The dev Compose file pins `container_name: wfk-dev-postgres` and ports 5442/8333/3100, so make a
clean copy and rename them there. Leave the repo file unchanged.

```bash
R=<scratch>/ui-clean; mkdir -p $R && git archive HEAD | tar -x -C $R
sed -i '' -e 's/container_name: wfk-dev-postgres/container_name: wfk-ui-postgres/' \
  -e 's/127.0.0.1:5442:5432/127.0.0.1:15443:5432/' -e 's/127.0.0.1:8333:8333/127.0.0.1:18340:8333/' \
  -e 's/127.0.0.1:3100:3100/127.0.0.1:13100:3100/' $R/docker/compose.dev.yml
printf 'WFK_APP_PASSWORD=%s\n' "$(openssl rand -hex 12)" > <scratch>/ui.env && chmod 600 <scratch>/ui.env
```

The dev profile sets neither `WFK_DEV_SIGNIN` nor `PUBLIC_ORIGIN` for `web`. Without them the
sign-in screen says Google sign-in isn't set up and every admin write is refused, so add a scratch
override file:

```yaml
# <scratch>/ui-override.yml
services:
  web:
    environment:
      WFK_DEV_SIGNIN: "1"
      PUBLIC_ORIGIN: http://localhost:13100
```

```bash
dc() { docker compose -p wfk-ui --env-file <scratch>/ui.env -f $R/docker/compose.dev.yml \
       -f <scratch>/ui-override.yml --profile dev "$@"; }
dc up -d --wait --wait-timeout 900
dc exec -T web sh -c 'cd backend && npx tsx scripts/load-demo-data.ts'     # 228 products, 172 live
dc exec -T postgres psql -U wfk -d wfk_dev -c "INSERT INTO staff_allowlist (email_lower, role) VALUES
  ('owner@example.com','owner'),('approver@example.com','approver'),('curator@example.com','curator')"
```

Use a new browser context (no cookies) for each person; T04 adds the sign-out route.

| Step | Do | Expect |
|---|---|---|
| a | `GET http://localhost:13100/api/health` | `{"ok":true,"db":"up","version":"dev"}` |
| b | `/admin`, sign in as `stranger@example.com` | "That email is not on the staff allowlist."; no cookie |
| c | sign in as `curator@example.com` | board loads; cookie `__Host-wfk_staff` (Secure, HttpOnly, Lax); "Move to" offers only discovered…commercial_onboarding; no control on Published or Suspended tiles |
| d | move a Discovered tile to Screened | tile is now under Screened |
| e | move a Selected tile to Expert review with no reason, then with one | "Skipping stages needs a recorded reason."; then it moves, and the reason is in `product_status_log` |
| f | new context, `approver@example.com`: publish a Commercial onboarding tile whose gate is under 11/11 | "The publish gate failed; the product was not published." plus the failing check labels; status unchanged |
| f | republish a Suspended tile at Gate 11/11 (at this seed, only Suspended products pass the gate) | Published count +1 |
| g | new context, `owner@example.com` | same board; Published tiles offer Suspended |
| h | SQL below | one `product.stage` row per successful move (3), none for the refused ones, no chat text |
| i | new context, `/admin` | "Staff sign-in", no board |

```sql
SELECT a.id, u.email AS actor, a.action, p.name, a.before, a.after
FROM audit_log a LEFT JOIN app_user u ON u.id = a.actor_id LEFT JOIN product p ON p.id::text = a.entity_id
ORDER BY a.id;
SELECT count(*) FROM audit_log WHERE before::text ~* 'chat|message' OR after::text ~* 'chat|message';  -- 0
```

`staff.sign_in` rows appear too, one per successful sign-in (`{"method":"dev"}`).

## 4. Cleanup

```bash
dc down -v --remove-orphans
docker rm -f -v wfk-check-pg wfk-check-s3
# remove only the images this run pulled; keep any that were already there
```
