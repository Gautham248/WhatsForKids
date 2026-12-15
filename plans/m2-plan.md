# M2 plan: staff login, admin screens, evidence, audit log, parent UI

Status: plan only. No M2 code, migrations or dependencies exist yet.
Written 2026-12-14 on branch `feat/prod-backend`, after the Phase 0 commit `19c439b` (M1 plus decisions Q1 to Q9).
Revised 2026-12-15 with the owner's decisions (D1 to D3, Q-M2-3, Q-M2-4) and seven plan edits; see "Decisions
recorded" at the end of section 12.
Inputs read: `AGENTS.md`, `docs/CLAUDE.md`, `plans/production-backend-plan.md` (sections 9, 12 to 15, and 15.1),
`docs/acceptance/m1-acceptance.md`, `docs/runbooks/*`, `providers.md`, `docs/curation/*`, `migrations/0001` to
`0020`, `backend/app/**`, `backend/src/**`, `packages/core/src/{csv,chat,rank,claims,types}.ts`,
`apps/demo/app/**` and `apps/demo/components/*`.

**Terms used throughout** (as in the production plan, plus these)

- **Staff**: a signed-in person whose role is `curator`, `approver` or `owner` (`user_role` in `0001_enums.sql`).
  Everyone else is a parent or a guest.
- **Allowlist**: the list of staff emails and their roles, kept by the client's owner.
- **Admin**: the staff screens under `/admin` in the backend.
- **Parent UI**: the parent-facing pages (chat and product page) ported from the demo into `backend/app/`
  (decision Q1).
- **Four-eyes rule**: the person who approves a piece of evidence, a profile or a reason line is not the person who
  prepared it.
- **Lane**: a stream of work that can run in parallel with another (staff lane, parent UI lane).

---

## 1. Summary and scope

### What M2 delivers

1. **Staff login with Google** and three roles (curator, approver, owner) from an allowlist. Server-side sessions
   that can be revoked at once. Parents cannot sign in yet (M3).
2. **Admin screens** ported from `apps/demo/app/admin/*`: pipeline board, product editor (details, interests,
   occasions, photo, editorial profile versions, reason lines, purchase route, evidence), gate view, stage moves,
   publish and unpublish, brands and authorisations (replacing `docs/curation/brands.sql`), CSV import and export,
   events and metrics, ops settings and spend.
3. **Evidence and files**: upload to the private bucket through the server, checks on type, size, pixels and hash,
   downloads streamed to signed-in staff as attachments, and the approval flow that makes evidence count.
4. **An audit log that cannot be edited**: every admin write records who, what, before and after, in the same
   transaction, and the table refuses updates and deletes. The app connects as a role that cannot change that
   (section 5.1).
5. **The parent UI lane** (Q1): the chat page and the product page in `backend/app/`, calling the M1 APIs, looking
   like the demo.
6. **Early catalogue tasks the curation pack asked for**: occasions through the CSV or an occasion editor, and an
   importer warning when a product has more than 3 interests.

### What M2 leaves out on purpose

- Parent sign-in, saved items, history, account deletion, consent screens, child profiles and wishlists (M3).
  `feature_flag.child_profiles` stays off in production.
- The scraper fetcher, adapters, weekly refresh and the diff queue screen (M4). The demo's `admin/diffs` and
  `admin/scraper` pages are not ported in M2.
- Switching on the real chat model in production (M4 model hardening; Anthropic items A1 to A3 are still open).
- Any change to ranking, the gate, visibility or the demo's behaviour that the three demo suites pin.
- Any new vocabulary value (categories, interests, bands, budget caps).

### Done criteria for M2

- Every row of `docs/acceptance/m2-acceptance.md` (written in task M2-T01) passes on staging.
- All M1 suites still pass, `test:parity` shows 0 differences, and the new suites in section 7 pass in CI.
- No admin screen, API response, log line or audit row contains chat text (privacy test with a canary string).
- Every product published on staging went through the admin screens, passed `publish_gate()` in SQL, and has an
  audit trail from import to publish.
- The load targets of section 11.8 of the production plan still hold on staging: 50 concurrent sessions and p95
  800 ms for rules-only turns, both **PROVISIONAL** until the client sends the Schedule B1 text (Q6).

### Assumptions (assumed; change if wrong)

| # | Assumption | If wrong |
| --- | --- | --- |
| A1 | The client creates the Google Cloud project and OAuth client before M2-T04 starts (`docs/curation/client-accounts-checklist.md` row 6) | Staff login waits; admin work continues behind a dev-only login that is refused outside `dev` and `ci` |
| A2 | Fewer than 20 staff accounts | A table is still fine; only the allowlist screen changes |
| A3 | Evidence files are PDFs or images under 10 MB | Raise the limit in one setting; large files may need direct-to-bucket upload |
| A4 | Evidence downloads are few (staff only) and under 10 MB, so the backend can stream them (section 4.2) | If volume grows, presigned GET with `response-content-disposition`; the `nosniff` header is then lost |
| A5 | The parent UI keeps the demo's look and copy; no new design work | A design pass adds 1 to 2 weeks to the parent lane |

---

## 2. Staff authentication

### 2.1 Flow

1. A staff member opens `/admin` and is sent to `/api/auth/google/start`.
2. The server makes a random `state`, a PKCE verifier and a nonce, keeps them in a short-lived, HTTP-only, signed
   cookie (10 minutes), and redirects to Google with scopes `openid email` only. The name is not requested, so it is
   never received (it was dropped from `app_user` by `0020`).
3. `/api/auth/google/callback` checks `state`, exchanges the code (with the PKCE verifier) at Google's token
   endpoint, and verifies the ID token: signature against Google's published keys, issuer, audience (our client id),
   expiry, nonce, and `email_verified = true`.
4. The email is looked up in the allowlist. Not on it: the person sees "This account is not a staff account", no
   `app_user` row is created, and the attempt is logged with a hash of the email only.
5. On the list: `app_user` is found by `google_sub` (or created), its `role` is set from the allowlist at every
   sign-in, a staff session is created, and the browser gets an opaque session cookie.

### 2.2 Sessions

- New table `staff_session` (migration `0021`): the id is the SHA-256 of a random 32-byte token (the cookie holds the
  token, the database holds only its hash), with `user_id`, `created_at`, `last_seen_at`, `expires_at`, `revoked_at`.
- Lifetime 12 hours, idle timeout 2 hours (decided, Q-M2-3), both in `ops_setting` (new columns in `0021`).
- Sign-out is `POST /api/auth/signout` only (JSON body, same Origin check as section 2.4); `GET` returns 405, so a
  link or image on another site cannot sign a curator out. It revokes the session row and clears the cookie.
- Cookie `__Host-wfk_staff`: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`. It is separate from the guest session
  cookie, and guests' cap counting (`session` table) is untouched.
- Revoking: the owner can end any staff session; removing someone from the allowlist ends all their sessions at once
  (the role check reads the allowlist on every request, section 2.3).

### 2.3 Roles and where they are enforced

| Action | Curator | Approver | Owner |
| --- | --- | --- | --- |
| Edit product details, interests, occasions, photo, drafts of profiles and reason lines, purchase routes | yes | yes | yes |
| Upload evidence | yes | yes | yes |
| Approve evidence, profiles, reason lines (four-eyes: not their own) | no | yes | yes |
| Move stages, publish, unpublish | stages only | yes | yes |
| Brands and authorisations | add, edit | yes | yes |
| CSV import and export | yes | yes | yes |
| Ops settings, spend ceilings, allowlist, end sessions | no | no | yes |
| Read the audit log | own entries | yes | yes |

- Every admin route handler calls one function, `requireStaff(req, role)`, before anything else. It reads the
  session, the user and the user's current allowlist role in one query. There is no route that skips it; a test
  lists every route under `backend/app/api/admin/` and calls each one without a session and with the wrong role.
- Page layouts under `/admin` also check, but only to choose what to show. The route handler is the authority.
- The four-eyes rule and the publish gate are enforced in SQL (sections 3.4 and 4.4), so a bug in a route handler
  cannot get round them. The gate stays single: the admin gate view only renders the rows of `publish_gate()`; there
  is no TypeScript copy of the checks (hard constraint 4, PD7).

### 2.4 Cross-site requests

- Every state-changing admin request is a `POST`, `PUT` or `DELETE` with a JSON body. The handler refuses it unless
  the `Origin` header equals the site's own origin (`PUBLIC_ORIGIN`) and the content type is `application/json`.
  `PUBLIC_ORIGIN` is required in staging and production (config refuses to load without it); where it is unset
  (dev or ci), every admin write is refused.
- `SameSite=Lax` on the cookie is a second layer, not the only one.

### 2.5 The allowlist

- Kept in a table `staff_allowlist (email_lower, role, added_by, added_at)` (migration `0021`), edited by owners in
  the admin, with every change in the audit log.
- The first owner is added once per environment with a command, `npm -w backend run staff:add -- --email <e>
  --role owner`, run on the server (the same way `brands.sql` works today). The command refuses to add a second
  owner if one exists, unless `--force` is given, and writes an audit row.

### 2.6 Implementation (decision D1, decided)

- **Our own flow and session store** (sections 2.1 and 2.2): the redirect, `state`, PKCE, nonce, code exchange,
  allowlist and sessions are our code. Auth.js is not used: its cookie and session model would have to be
  reconciled with section 2.2 and an adapter written for `app_user`.
- **ID token verification with `jose`** (panva/jose, MIT, no dependencies of its own), not hand-written JWK and
  RS256 code. `jwtVerify` checks the signature, `alg` (pinned to `RS256`), issuer (`https://accounts.google.com` or
  `accounts.google.com`, the two values Google uses), audience and expiry, with a 60-second clock tolerance; our
  code then checks `nonce` and `email_verified`. This removes the part of the work where a hand-written mistake is
  hardest to see in review.
- **Signing keys go through our egress fetch, not `jose`'s.** `createRemoteJWKSet` would fetch with the global
  `fetch` and step around the egress allowlist (`backend/src/egress.ts`). We fetch
  `https://www.googleapis.com/oauth2/v3/certs` with the egress fetch, cache it for the time Google's
  `Cache-Control` says (refetch once on an unknown `kid`, at most once a minute), and hand the keys to
  `createLocalJWKSet`. The fake Google in the auth suite serves its own JWKS the same way.
- **New dependency:** `jose` (runtime, backend only). It is pinned to an exact version and listed in the dependency
  section of the M2 acceptance doc. It is a library and sends nothing anywhere, so it adds no row to
  `providers.md`.

Three Google hosts join the egress allowlist and `providers.md`: `accounts.google.com` (browser redirect only),
`oauth2.googleapis.com` (token exchange) and `www.googleapis.com` (signing keys).

### 2.7 Dev-only sign-in

`/api/auth/dev` lets admin work go ahead without Google (section 8). Two guards, so that a wrong setting cannot
open it:

- **The handler** returns 404 (the API's own `not_found` response, no `Set-Cookie`, no session row) unless
  `WFK_ENV` is `dev` or `ci` **and** `WFK_DEV_SIGNIN=1`. (Next's unknown-route page is HTML and cannot be compared
  in-process, so the API's JSON `not_found` is the reference; decided in the T03 outline.)
- A dev user has no Google subject: `app_user.google_sub` is `dev:<email>`. The role always comes from
  `staff_allowlist`, never from `app_user.role`.
- **At startup** (`backend/src/config.ts`, run by `check:startup` and by the server at boot), `WFK_DEV_SIGNIN=1`
  together with `WFK_ENV` `staging` or `production` is a configuration error: the process exits 1 and logs the
  setting's name, never its value.
- **Tests:** `auth.spec.ts` starts the app with `WFK_ENV=staging` and with `WFK_ENV=production` (with and without
  `WFK_DEV_SIGNIN`) and checks that `GET` and `POST /api/auth/dev` return 404, set no cookie and create no
  `staff_session` row. `startup.spec.ts` gains the exit-1 cases.

---

## 3. Admin screens

### 3.1 Screens, in build order

| Screen | Ported from | Reads | Writes (each writes an audit row) |
| --- | --- | --- | --- |
| Sign in, sign out, "not a staff account" | new | session | `staff_session` |
| Pipeline board | `apps/demo/app/admin/page.tsx` | products by stage, gate summary per product | stage moves (`product.status`, `product_status_log` with reason; skip reasons required) |
| Product editor | `apps/demo/app/admin/p/[id]/page.tsx` | product, gate rows (`publish_gate()`), evidence, profile versions, reason lines, route | details, interests, occasions, photo, profile drafts, reason lines, route, evidence |
| Gate view (inside the editor) | the demo's gate panel | `publish_gate()` rows only | none |
| Publish and unpublish (inside the editor) | the demo's buttons | gate rows | `product.status`; the SQL trigger refuses a failing publish and the screen shows its message |
| Brands and authorisations | new (replaces `docs/curation/brands.sql`) | brands, authorisations, expiry warnings | brand, authorisation with its letter (asset kind `authorisation`) |
| CSV import and export | `apps/demo/app/admin/csv/page.tsx` | `import_run` history | upload to the same job as `csv:import`; export download |
| Events and metrics | `apps/demo/app/admin/events/page.tsx` | daily rollups, counts, coded slots | none |
| Ops settings and spend | `apps/demo/app/admin/ops/page.tsx` | `ops_setting`, `spend_alert`, `llm_usage` totals | `ops_setting` (owner only) |
| Staff and sessions | new | allowlist, sessions | allowlist, session revoke (owner only) |
| Audit log | new | `audit_log` | none |

### 3.2 Rules every screen follows

- **No chat text anywhere.** The events screen shows coded slots and product ids only, the same data the database
  holds (hard constraint 2). The demo's `Inspector.tsx` (which shows the parser's working on typed text) is **not**
  ported.
- **The model never writes text a parent sees.** Any field filled by a model draft is labelled "AI draft" in
  `editorial_profile.source_labels` and cannot be approved until a person edits or accepts it; approval records who.
  (M2 builds no model drafting; the label rule is for when M4 adds it.)
- **Restricted claims.** When a curator saves copy, the editor shows at once which claim types the text now asserts
  and which lack evidence, from the stored `product.asserted_claims` and `missing_evidence()`. This closes F16 for
  the curator: the warning comes at edit time, not at the nightly sweep. Visibility in SQL still hides the product
  in the meantime.
- **Gender is wording only**: no screen offers gender as a filter or a ranking input.
- **Sponsored**: the ops switch stays off by default; turning it on is owner-only and audited. It cannot affect the
  gate, visibility or diversity caps (they run before the sponsored slot in core).
- **URLs**: purchase route URLs are typed by staff and stored; `/out/:id` keeps building the destination on the
  server. The admin never fetches a URL a brand supplied.

### 3.3 Occasions (early M2; decision D3)

- **Data entry:** a new optional CSV column `occasions` (slugs separated by `|`, from `occasion`) and an occasion
  picker in the product editor. Both write `product_occasion`. The export gains the column; old files without it
  still import (the header check accepts both forms for one release, then the old one is retired with notice).
  *As built (T02):* the column sits after `interests`; four headers are accepted (new and M1, each with or without
  `status`), and columns are read by name. A file without the column leaves every product's occasions as they are;
  a blank cell clears them. The two M1 forms are retired after the M2 staging acceptance, with notice to the
  curators.
- **Search:** today nothing reads `product_occasion`; an occasion query is treated as a gift query (`giftable`).
  Making search *match* occasions changes what parents see and breaks parity with the demo (the demo's products have
  no occasions). *Recommended:* M2 stores occasions only; matching is a separate, approved change with its own
  parity cases. **Decided (D3): M2 stores occasions only.** Matching is the pre-launch task PL-1 "occasion
  matching" (section 10), with its own parity cases, and it does not start without the owner's approval.

### 3.4 Approvals in SQL (four-eyes)

Decided (D2): four-eyes at launch, enforced in SQL, with an owner override for emergencies.

Migration `0024` (renumbered from `0023`, which T02 took for the import counts; the comment in the applied
`0021` still says 0023): one `BEFORE UPDATE` trigger function, attached to `evidence`, `editorial_profile` and
`reason_line`, fires when a row moves to approved (`evidence.status`, `editorial_profile.state` or
`reason_line.approved_at` going from empty to set). The approver is the row's own column (`evidence.approver_id`,
`editorial_profile.approved_by`, `reason_line.approved_by`); the preparer is `asset.uploaded_by` for evidence,
`editorial_profile.drafted_by` (text: a user id or `llm:<model>`) and a new `reason_line.drafted_by`. The trigger:

1. Refuses the approval if the approver's current role (from `app_user` and `staff_allowlist`) is not `approver`
   or `owner`.
2. If the approver is not the preparer, allows it. A model draft (`llm:...`) never matches a person, so a human
   always approves model text.
3. If the approver is the preparer, refuses it **unless all of these hold**, which is the override:
   - the approver's current role is `owner`;
   - an `audit_log` row exists **in the same transaction** with action `approval.override`, `actor_id` equal to the
     approver, and `entity` and `entity_id` equal to this exact row;
   - that row's `after->>'reason'` is at least 10 characters after trimming.

To make "in the same transaction" checkable, `0021` adds `audit_log.txid bigint NOT NULL DEFAULT txid_current()`
and an index on `(txid, action)`. The override route writes **one** audit row, `approval.override`, with the reason
and the before and after state, and then updates the entity. There is no second "approve" row for an override.

**Why this is not a general bypass:** there is no session setting, flag column, database role or function argument
that turns the check off. Each override is tied to one owner, one row of one table and one transaction, and it
cannot happen without its audit row. Because `audit_log` refuses `UPDATE` and `DELETE` (section 5) and the app role
cannot drop or disable triggers (section 5, role split), the row cannot be removed afterwards. A curator or approver
cannot use the path even if they write the audit row themselves (step 3, first condition). The admin shows the
override as a separate, owner-only button that asks for the reason. Overrides are listed on the audit screen with a
filter of their own.

Schema tests (`staff.spec.ts`), run as the app role:

- An approver approving their own upload, profile or reason line is refused, on each of the three tables.
- A curator approving anything is refused.
- An owner approving their own work is refused when there is no override row; when the override row is for another
  entity id; when it was written in an earlier transaction; when the reason is blank or shorter than 10
  characters; and when the actor is another owner.
- An owner override with a valid row in the same transaction succeeds, and exactly one `audit_log` row exists for
  it.
- An approver who writes an `approval.override` row for their own work is still refused, and so is a curator who
  writes one and tries to approve (the curator is refused at step 1 and again at step 3).
- Approval by a different approver succeeds without any override row.

### 3.5 Small fixes carried into the CSV screen

- An importer **warning** (not an error) when a row has more than 3 interests; the import still runs, and the screen
  and CLI list the lines.
- The result line says `created N, updated N, unchanged N` instead of "N rows applied" (finding M2F2).
- *As built (T02):* the counts were computed but not kept (`import_run` had only `rows_ok`), and warnings had
  nowhere to go, so migration `0023_import_counts.sql` adds `rows_created`, `rows_updated`, `rows_unchanged` and
  `warnings` to `import_run` (`rows_ok` stays their total). A sales import reports `inserted N`.

---

## 4. Evidence and files

### 4.1 Upload

- Through the backend, not straight to the bucket: `POST /api/admin/assets` with the file as the body. Checks before
  storing: size limit (10 MB, setting), type by content (PDF magic bytes, JPEG, PNG, WebP), not by file name; SHA-256
  computed while streaming; the same hash already stored returns the existing asset.
- Stored at `assets/<kind>/<uuid>` in the private bucket. The `asset` row (kind, key, type, bytes, hash, uploaded by)
  is written in the same transaction as the evidence or photo row that uses it; a failed transaction leaves an
  orphan object that a weekly job deletes (no row, older than a day).
- Photos are re-encoded (resize, strip metadata) before they are stored, so location data in a photo never reaches
  parents. `/img/:assetId` (M1) keeps serving only photos of visible products.

### 4.1a Photo re-encoding

- **Library: `sharp`** (Apache-2.0; it bundles libvips, which is LGPL-3.0, as prebuilt binaries). A new runtime
  dependency of the backend, pinned to an exact version. It runs only on our server and sends nothing out, so there
  is no `providers.md` row. The libvips licence goes in the acceptance doc's dependency list.
- **Docker impact:** `sharp` installs its binaries as optional npm packages (`@img/sharp-linuxmusl-x64` or `-arm64`
  on our `node:24-alpine` images), so `npm ci --ignore-scripts` in `docker/web.Dockerfile` needs no change and no
  `apk` packages. The web image grows by about 20 MB. Next.js already treats `sharp` as a server-external package;
  T07 confirms that the standalone output contains `node_modules/@img/*` and adds a build check that fails if it
  does not. Images must be built on, or for, the server's CPU architecture: an arm64 laptop building an x64 image
  needs `--platform linux/amd64` at `npm ci`. The worker image is unchanged; uploads are handled in the web app.
- **Limits:** input of 10 MB at most (section 4.1), then `sharp(buf, { limitInputPixels: 40_000_000, failOn:
  'error' })` (40 megapixels, for example 8000 × 5000, against `sharp`'s default of about 268 million). The
  declared width and height are read from the header with `metadata()` and refused **before** decoding if either
  side is over 10 000 pixels. Output: longest side 1600 pixels, WebP, every metadata block removed (no `withMetadata`),
  EXIF orientation applied first. `sharp.concurrency(1)` and `sharp.cache(false)` keep memory bounded on the shared
  server.
- **Tests (`assets.spec.ts`):** a decompression bomb (a PNG of a few KB that declares 20 000 × 20 000 pixels) is
  refused with 413 before decoding, and the process's memory stays under a set limit; a JPEG with GPS EXIF comes out
  with no EXIF; a truncated JPEG is refused; a PNG renamed `.pdf` is treated as a PNG.

### 4.2 Download

- Evidence and authorisation letters are never public. Staff open them through `/files/:assetId`. The route checks
  the staff session and **streams the object through the backend, never buffered**: the storage read's
  `ReadableStream` goes straight into the `Response`, with no `arrayBuffer()`, `Buffer.concat` or temporary file.
  The headers are:
  `Content-Type` (the type found from the content at upload, never the file name), `Content-Disposition:
  attachment; filename="<kind>-<assetId>.<ext>"` (no file name chosen by a user), `X-Content-Type-Options: nosniff`,
  `Cache-Control: private, no-store` and `Content-Security-Policy: sandbox; default-src 'none'`. Every download
  writes an audit row.
- *Why streaming and not a presigned redirect (a change from the first draft):* a presigned S3 URL can carry
  `response-content-disposition` and `response-content-type`, but the response headers come from the storage
  provider, and S3-compatible providers cannot be made to send `nosniff`. The files are small (10 MB at most) and
  only staff download them, so streaming costs little. It also removes the need for the provider to support
  presigned GET (old A4, R7). `backend/src/storage.ts` needs no `presign` function in M2 (finding M2F6 is resolved
  by this design. `0005` is not edited, because migrations are checksummed; `0021` adds `COMMENT ON COLUMN
asset.storage_key` stating that documents are served only through `/files/:assetId`).

### 4.3 Evidence approval

- A curator uploads and fills in claim type, claim text, issue date and expiry. It is `pending` and does not count.
- An approver (not the uploader) approves or rejects it. Approved evidence counts from that moment, until its expiry
  (India day, `app_today`). Nothing in TypeScript decides whether evidence is current: the editor reads
  `evidence_current` and `missing_evidence()`.
- Expiry warnings: the pipeline board lists evidence and brand authorisations that expire in the next 30 days.

---

## 5. Audit log

- **What is recorded:** every admin write: actor, action (`product.update`, `evidence.approve`, `stage.move`,
  `asset.download`, `staff.signin`, and so on), entity and id, `before` and `after` (only the changed columns), time.
  Written by one helper, `audit(trx, ...)`, inside the same transaction as the change, so there is no change without
  its row and no row without its change.
- **What is never recorded:** chat text, slots tied to a person, cookies, tokens, passwords, file contents, or the
  email of a person who was refused sign-in (a hash only). A privacy test scans the table after the API suite.
- **Cannot be edited:** migration `0021` adds triggers that refuse `UPDATE`, `DELETE` and `TRUNCATE` on
  `audit_log`. The app also has no privilege to change, drop or disable those triggers, because of the role split
  below (moved from M4 into M2 by the owner; finding M2F5).

### 5.1 Database roles (task M2-T01b)

| Role | Used by | Can | Cannot |
| --- | --- | --- | --- |
| The migration user (`wfk`, which already owns the schema; decided at T01b) | `db:migrate`, `db:init`, codegen, the schema dump, the backup, and `staff:add`; never the running app | Own every table, function and trigger; run DDL | Be reached from web or worker (its secret, `database_url_owner`, is mounted only into `migrate` and `backup`) |
| `wfk_app` | web, worker, CLI jobs, every test suite | `SELECT`, `INSERT`, `UPDATE`, `DELETE` on app tables as granted per table; `SELECT` on views, vocabulary, `deployment_env` and `pgmigrations`; `USAGE` on sequences; DML on pg-boss tables | Any DDL; drop or disable a trigger (needs ownership); `UPDATE`, `DELETE` or `TRUNCATE` on `audit_log`; `TRUNCATE` on anything; `CREATE` in `public` or `pgboss` |

- Built in T01b as migration `0022_roles.sql`. The owner is the existing migration user, not a new `wfk_owner`
  role, so no ownership has to be moved. `wfk_app` is created once per server by the superuser
  (`docs/runbooks/deploy.md`, "Database roles"); `0022` only grants, and stops if the role is missing.
- **No automatic table grants** (decided at T01b): default privileges give new sequences `USAGE` only. Each new table's
  migration grants what the app needs, and `staff.spec.ts` fails on any table or view without a recorded decision.
- **pg-boss** (checked in 12.41): `createQueue` does DDL only for partitioned queues (ours are not); queue-stats
  partitions and `TRUNCATE` are used only by options and calls we do not use; background index builds after an
  upgrade run only with `migrate: true`. So `db:migrate` installs or upgrades pg-boss, creates the five queues and waits
  for index builds, as the owner (`backend/src/db/pgboss-install.ts`); the worker and the CLI start pg-boss with
  `migrate: false` as `wfk_app`.
- **Secrets:** `database_url` (now `wfk_app`) for web and worker; `database_url_owner` for migrate and backup. The
  backup uses the owner so that a table without an app grant cannot break the nightly dump.
- **Known gap until T14: dev Compose still uses owner credentials.** In `docker/compose.dev.yml` the `--profile dev`
  web and worker containers connect as `wfk` (the owner), because that file holds committed dev credentials and the
  `wfk_app` password is kept only in each developer's uncommitted `backend/.env`. Tests, CI and staging and production
  Compose already use `wfk_app`. **T14 must switch dev Compose to `wfk_app`** (reading the URL from the developer's
  `.env`, not a committed password), add a migrate step that installs pg-boss as the owner, and check that
  `--profile dev` starts with the worker on `migrate: false`. *Done in T14:* web and worker get
  `postgres://wfk_app:${WFK_APP_PASSWORD}@postgres:5432/wfk_dev`, the password read from the developer's
  `backend/.env` through `--env-file`. A one-shot `migrate` service, the only one with the owner URL, runs
  `backend/scripts/dev-app-role.ts` (creates `wfk_app` if missing, never changes a password, refuses outside `dev`)
  and then `db:init --env dev` (a fresh database also needs its `deployment_env` row, or web refuses to start).
- **Tests:** templates are migrated as the owner; every suite connects as `wfk_app`. Steps that need the owner (DDL,
  disabling a trigger to simulate a bypass, writing `deployment_env`, migrating up and down) use a separate owner
  connection named in the test.
- **Schema dump:** `db:dump-schema` uses `--no-privileges`, so grants do not appear in `docs/docs/schema.sql`; the
  schema test checks them instead. Codegen is limited to the `public` schema.
- **Still M4:** the scraper's own role with column grants. The pattern built here is reused.
- **Cost (estimate before building):** T01 was M. The role split is a separate task, T01b, size M (about 4 days): the grants migration and
  default privileges, moving pg-boss installation into migrate, the second secret and Compose wiring, the test
  harness running as two roles, and runbook steps. Together T01 and T01b are about 8 days, at the top of L rather
  than M. They are split so the audit trigger and `staff_session` (T01) do not wait for the role work.
- **Retention:** kept for the life of the product; it holds staff actions, not parent data. Parent-linked rows do not
  exist in M2.
- **Screen:** filter by entity, actor and date; export as CSV (with the formula-injection guard from M1).

---

## 6. Parent UI port (decision Q1)

### 6.1 Scope

| Demo page | M2 | Notes |
| --- | --- | --- |
| `apps/demo/app/page.tsx` (chat) | yes | Calls `POST /api/chat/turn`; renders `reply` exactly as the API returns it (templates from core) |
| `apps/demo/app/p/[id]/page.tsx` (product) | yes | Calls `GET /api/products/:id`; "What we checked" only from the API's evidence lines |
| `apps/demo/app/out/[id]/page.tsx` | no | Production `/out/:id` is a server redirect (M1); the demo page only imitated it |
| `apps/demo/app/how-it-works/page.tsx` | no | Demo explainer; not a parent page |
| `saved`, `history`, `account`, `w/[code]` | no | Need parent accounts (M3) |

### 6.2 How it is built

- Pages in a route group `backend/app/(parent)/` so the parent pages, the admin pages and the APIs share one Next.js
  app and one origin (no CORS, one cookie domain).
- Components are copied from `apps/demo/components/Shell.tsx` and `bits.tsx` and the CSS from
  `apps/demo/app/globals.css`, then the state layer is replaced: no `localStorage`, no `store.tsx`; the page keeps
  only the coded state the API returns (`slots`, shown ids) in memory. The demo stays as it is.
- The page never sends or keeps chat text after the request: the text box is cleared and only the API's coded reply
  is kept. No analytics script.
- Page caching: HTML is not cached at Cloudflare for the chat page (it carries the session); product pages may use
  the same `s-maxage` and purge rules as `GET /api/products/:id`.
- Caddy's current header `Content-Security-Policy: default-src 'none'` is right for APIs but blocks every page
  (finding M2F4). Pages get their own policy: scripts and styles from self only (Next.js nonce), images from self,
  connections to self only, `frame-ancestors 'none'`.

### 6.3 What must stay the same

- Same replies, cards and reason lines as the demo for the same coded state: the parity test (M1) already proves the
  logic; an API-level snapshot test proves the page renders what the API returns, using coded fixtures (never chat
  text in fixtures or snapshots).
- Accessibility: the demo's keyboard and screen-reader behaviour is kept; an axe check runs on the two pages in CI.

---

## 7. Testing

| Suite | New in M2 | Proves |
| --- | --- | --- |
| `test:schema` | `staff.spec.ts` | `staff_session` stores only token hashes; audit log refuses update, delete, truncate; four-eyes triggers and the owner override (section 3.4); as `wfk_app`: no DDL, no trigger drop or disable, every table has a grant decision (section 5.1); allowlist is unique by lower-case email |
| `test:api` | `auth.spec.ts` | Full sign-in against a fake Google (local key pair and JWKS): wrong state, wrong nonce, wrong audience, expired token, unverified email, not on the allowlist, role change at next request, revoke, idle and absolute expiry; `/api/auth/dev` returns 404 with no cookie and no session under `WFK_ENV` staging and production (section 2.7) |
| `test:api` | `admin-roles.spec.ts` | Every route under `backend/app/api/admin/`, plus `POST /api/auth/signout`, refuses no session, the wrong role, a foreign `Origin` and a non-JSON body (the route list is read from the folder, so a new route is covered automatically); `GET /api/auth/signout` returns 405 and leaves the session alive |
| `test:api` | `admin-catalogue.spec.ts` | Each editor write produces exactly one audit row in the same transaction; a failing publish returns the gate's message and leaves the product unchanged; occasions from CSV and editor; >3 interests warns |
| `test:api` | `assets.spec.ts` | Type by content, size limit, duplicate hash, orphan cleanup; decompression bomb refused before decoding, pixel limit, GPS EXIF removed (section 4.1a); `/files/:assetId` sends `Content-Disposition: attachment`, `nosniff`, `no-store` and the sandbox CSP; a flat-memory test downloads a file several times larger than a set memory budget and checks the process's memory stays within it. Runs against the SeaweedFS container (section 8) |
| `test:privacy` | additions | A canary chat message sent through the turn API never appears in any admin response, log line, audit row or table |
| `test:security` | additions | CSP on pages; cookies `__Host-`, `Secure`, `HttpOnly`; `/files/:assetId` never serves without a session; no open redirect in the sign-in `next` parameter |
| `test:parity` | none | Must stay at 0 differences; any occasion matching (D3) adds its own cases |
| Browser | `backend/test/e2e/`, Playwright, CI only (decided, Q-M2-4) | Sign in, edit, upload evidence, approve as a second user, publish; parent chat to product page |

Test data: synthetic catalogue and fictional staff only; the synthetic guard and its tests stay as they are.

---

## 8. Environments

| Environment | M2 additions |
| --- | --- |
| Dev | A dev-only sign-in (`/api/auth/dev`, section 2.7), so admin work does not wait for Google; SeaweedFS replaces MinIO as the local S3 (task M2-T14) |
| CI | Fake Google for the auth suite; no real Google calls; a SeaweedFS service container for `assets.spec.ts` and the storage tests; Postgres with the two roles (section 5.1) |
| Staging | Real Google OAuth client with the staging redirect URI; staging allowlist; synthetic data allowed |
| Production | Production OAuth client and redirect URI; production allowlist; synthetic data blocked (unchanged); `child_profiles` off (unchanged) |

New settings (all through `backend/src/config.ts`, secrets as files per `docs/runbooks/secrets.md`):
`GOOGLE_CLIENT_ID`, `google_client_secret` (secret file), `STAFF_COOKIE_KEY` (secret file, signs the short-lived
sign-in cookie). `providers.md` gains the three Google hosts and corrects the Google row's data fields to subject id
and email only. The deploy runbook gains "add the first owner" and "rotate the OAuth secret".
Also: `WFK_DEV_SIGNIN` (section 2.7) and the `database_url_owner` secret file (section 5.1).

### 8.1 Local S3 for dev and CI (finding M2F1, task M2-T14)

Checked on 2026-12-15:

- **MinIO:** the `minio/minio` repository was archived on 25 April 2026. Its README says "THIS REPOSITORY IS NO
  LONGER MAINTAINED" and "We will no longer provide pre-compiled binary releases for the community version"
  (<https://github.com/minio/minio>). `https://hub.docker.com/r/minio/minio` returned 404. The pulls that failed
  on 2026-12-14 were not a passing fault.
- **LocalStack:** the current `localstack/localstack` image needs a token: "An Auth Token is a mandatory credential
  required to start the LocalStack container" and "CI environments should use a dedicated CI Auth Token"
  (<https://docs.localstack.cloud/aws/getting-started/auth-token/>). The free Hobby plan is "For hobbyists & other
  non-commercial usage" (<https://www.localstack.cloud/pricing>). Our use is client work, so it would need a paid
  plan and a CI secret. The old Community image (the 3.8.1 tag used in the curation dry run) "will no longer receive
  product updates". We did not confirm its licence or whether it still starts without a token, so it is not a
  base to build on.
- **Chosen: SeaweedFS** (`chrislusf/seaweedfs` on Docker Hub, Apache-2.0,
  <https://github.com/seaweedfs/seaweedfs>). Its S3 gateway supports presigned URLs and multipart uploads, and it
  runs as one container (`weed server -s3`). Rejected: Adobe S3Mock, whose README says presigned URLs are
  "Accepted but not validated".
- **Task M2-T14 (S):** switch the dev web and worker containers from the owner to `wfk_app` (section 5.1, known
  gap), and replace the `minio` and `minio-init` services in `docker/compose.dev.yml` with `seaweedfs`
  (pinned tag, not `latest`) and a bucket-creating init step; add the same image as a service container in
  `.github/workflows/ci.yml` for `assets.spec.ts` and a new SigV4 round trip in `storage.spec.ts` (today CI has no
  S3 at all; storage tests use a fake fetch). Update `providers.md` (Docker Hub row: `seaweedfs` in dev and CI,
  `minio` removed) and the curation dry-run note. T14 checks the SigV4 header signing in
  `backend/src/storage.ts` against SeaweedFS first; if it fails, that is a finding, not a reason to go back to a
  token-gated image.
- **CI today and after:** CI uses only `postgres:16-alpine` as a service. After T14 it also runs SeaweedFS. No
  token or paid account is needed in either place.
- *As built (T14):* `chrislusf/seaweedfs:4.57` (amd64 and arm64). The image's own command, `weed mini`, needs no
  override, so CI uses it as an ordinary service container; the `AWS_*` variables become its admin identity and
  `S3_BUCKET` is created at start, so dev needs no init container. Only the S3 port is published (its WebDAV, IAM and
  admin ports have no authentication). Our header signing passed against it before anything was built: signed `GET`
  and `PUT` (keys with spaces, `+`, `!*'()` and non-ASCII), a signed query string (including a value with a space and
  a plus, parameters in any order); refused: a wrong secret (`SignatureDoesNotMatch`), a 20-minute-old date
  (`RequestTimeTooSkewed`), a body that does not match the signed hash (`XAmzContentSHA256Mismatch`). The same checks
  are the round trip in `storage.spec.ts`. `assets.spec.ts` uses it from T07.

---

## 9. Work breakdown

### 9.1 M2 tasks, in order

Sizes: S up to 2 days, M 3 to 5 days, L 6 to 10 days, for one person. The size column also gives the working days
used for the sums in section 9.2.

| ID | Task | Files | Depends on | Size (days) | Verified by | Hard constraint |
| --- | --- | --- | --- | --- | --- | --- |
| M2-T01 | Migration `0021`: `staff_session`, `staff_allowlist`, audit log append-only triggers and `txid` column, session settings, `asset.storage_key` comment; acceptance doc | `migrations/0021_staff_auth.sql`, `backend/test/schema/staff.spec.ts`, `docs/acceptance/m2-acceptance.md` | — | M (4) | `test:schema`; checksums; dump check | 2, 11 |
| M2-T01b | Database role split (section 5.1): `wfk_app` with per-table grants (owner = the existing migration user), pg-boss installed by migrate, second secret, test harness on two roles, runbook | `migrations/0022_roles.sql`, `backend/scripts/db.ts`, `backend/worker/index.ts`, `backend/scripts/import-cli.ts`, `backend/test/helpers/test-db.ts`, `docker/compose.yml`, `docs/runbooks/deploy.md` | T01 | M (4) | `staff.spec.ts` role cases; all suites green as `wfk_app` | 2, 11 |
| M2-T02 | Occasions in CSV (import, export, header compatibility) and >3 interests warning; result counts wording | `packages/core/src/csv.ts`, `backend/src/csv/products.ts`, `backend/scripts/import-cli.ts`, `backend/src/jobs/import-run.ts`, `migrations/0023_import_counts.sql`, `docs/curation/*`; tests in core and backend CSV, worker jobs, `staff.spec.ts` column grants | — | M (3) | core and backend CSV tests; round trip | 12 |
| M2-T03 | `requireStaff`, audit helper, Origin check, dev-only sign-in | `backend/src/auth/*`, `backend/src/audit.ts`, `backend/app/api/auth/dev/route.ts`, `backend/src/config.ts`, `backend/src/http.ts`; tests `auth.spec.ts`, `admin-roles.spec.ts`, `startup.spec.ts`, `config.spec.ts` | T01 | M (4) | `admin-roles.spec.ts` skeleton; dev sign-in 404 and startup cases | 2 |
| M2-T04 | Google sign-in (D1: own flow, `jose` for token checks, JWKS through egress), staff sessions, POST-only sign-out, `staff:add` command | `backend/src/auth/google.ts`, `backend/app/api/auth/google/**`, `backend/app/api/auth/signout/route.ts`, `backend/scripts/staff-add.ts`, `providers.md`, `backend/src/providers.ts` | T03, A1 | L (6) | `auth.spec.ts` | 10 |
| M2-T05 | Admin layout, pipeline board, stage moves | `backend/app/(staff)/admin/**`, `backend/app/(staff)/layout.tsx`, `backend/app/api/admin/stages/route.ts`, `backend/src/admin/*`, `backend/src/http.ts` (error codes), backend tsconfigs | T03 | M (4) | `admin-catalogue.spec.ts` | 4 |
| M2-T06 | Product editor: details, interests, occasions, profile drafts, reason lines, route, gate view, publish | same, `backend/app/api/admin/products/[id]/route.ts` | T05 | L (9) | `admin-catalogue.spec.ts`; gate message shown | 3, 4, 5, 6, 7 |
| M2-T07 | Assets: upload, streamed `/files/:assetId` with attachment and `nosniff` headers, photo re-encode with `sharp` and pixel limits, standalone build check for `@img/*`, orphan job | `backend/src/storage.ts`, `backend/app/api/admin/assets/route.ts`, `backend/app/files/[assetId]/route.ts`, `docker/web.Dockerfile` | T03, T14 | M (5) | `assets.spec.ts` | 9 |
| M2-T08 | Evidence and approvals, four-eyes migration `0024` with the owner override (D2, section 3.4) | `migrations/0024_four_eyes.sql`, editor routes | T06, T07, T01b | M (4) | `staff.spec.ts`, `admin-catalogue.spec.ts` | 4 |
| M2-T09 | Brands and authorisations screen; retire `brands.sql` to a fallback | `backend/app/(staff)/admin/brands/page.tsx`, `docs/curation/brands.sql` | T07 | S (2) | API tests | 7 |
| M2-T10 | CSV screen, events and metrics, ops and spend, staff and sessions, audit log screens | `backend/app/(staff)/admin/**` | T05 | L (8) | API tests; privacy canary | 2, 6 |
| M2-T11 | F23: pill-tap cap and per-address limit read from `ops_setting` | `packages/core/src/chat.ts`, `backend/src/turn/handle.ts` | — | S (1) | core test; demo suites unchanged | — |
| M2-T12 | Parent UI lane: chat and product pages, page CSP | `backend/app/(parent)/**`, `docker/Caddyfile` | — (parallel) | L (9) | page snapshot tests; axe; security CSP test | 2, 3, 4, 5 |
| M2-T13 | Staging rollout, acceptance run, load re-run (PROVISIONAL targets) | `docs/acceptance/m2-acceptance.md`, `docs/runbooks/deploy.md` | all | M (4) | acceptance rows on staging | all |
| M2-T14 | Local S3: SeaweedFS replaces MinIO in dev, and joins CI (section 8.1); dev Compose web and worker switch from owner credentials to `wfk_app` (section 5.1) | `docker/compose.dev.yml`, `.github/workflows/ci.yml`, `backend/test/unit/storage.spec.ts`, `providers.md`, `docs/curation/import-dry-run.md`, `backend/scripts/dev-app-role.ts` and its spec, `backend/.env.example` | — | S (2) | `--profile dev` starts on a clean machine; SigV4 round trip in CI | 10 |

### 9.2 Lanes, split and totals

**Sum of task days (M2):** T01 4, T01b 4, T02 3, T03 4, T04 6, T05 4, T06 9, T07 5, T08 4, T09 2, T10 8, T11 1,
T12 9, T13 4, T14 2. **Total 69 person-days.** With the size ranges at their low and high ends, the total is 50
to 95.

**Balanced split** (instead of one person per lane, which left person B idle after T12):

| Person | Tasks, in order | Days |
| --- | --- | --- |
| A | T01 → T01b → T03 → T05 → T06 → T08 → T02, then half of T13 | 4+4+4+4+9+4+3+2 = 34 |
| B | T12 → T14 → T11 → T04 → T07 → T09 → T10, then half of T13 | 9+2+1+6+5+2+8+2 = 35 |

Dependencies hold in this order. B starts T04 on day 13, after A finishes T03 on day 12. B finishes T07 on day 24,
before A starts T08 on day 26. A finishes T05 on day 16, well before B starts T10 on day 27. T01b is finished
before T08 starts.

**M2 calendar:** about 35 working days, which is 7 weeks, plus review and integration slack. That makes **7 to 8
weeks for two people**, up from the 5 to 7 weeks in the first draft. The increase comes from T01b (moved from M4),
T14 and the per-task days being written out.

**M2, M3 and M4 together.** Using section 10's sizes (M3 2 to 3 weeks, M4 3 to 4 weeks, with T01b now taken out of
M4), the remaining backend is **about 12 to 15 weeks for two people**. That is more than the 10 to 14 weeks the
owner expected, and well above the production plan's original 6 to 8 weeks, which was for the whole backend
including M1. The original figure did not cover the parent UI port (Q1), the four-eyes rule (D2), the role split,
or the M1 findings that later became work. This estimate rests on these assumptions:

1. Two people working full time on this project, with no other client work.
2. The client's accounts arrive on time: the Google OAuth client (A1), the staging server and Postgres superuser
   access to create the roles, and the S3 bucket.
3. No design pass on the parent pages (A5).
4. Schedule B1 (Q6) does not raise the load targets above section 11.8 of the production plan.
5. Anthropic items A1 to A3 close without a change of model provider or region.
6. Reviews are turned around within one working day, and no scope is added (for example, PL-1 occasion matching is
   outside these totals).
7. M3 and M4 sizes are rough and get their own plans. Either one could move this range by a week or more.

### Files to change (M2)

| File | Change |
| --- | --- |
| `migrations/0021_staff_auth.sql` | Created in T01: staff sessions, allowlist, audit append-only triggers and `txid`, session settings |
| `migrations/0022_roles.sql` | Created in T01b: `wfk_app` grants, default sequence privileges |
| `backend/test/schema/staff.spec.ts` | Created in T01 and T01b (allowlist, sessions, audit log, app role); T08 adds the four-eyes cases |
| `docs/acceptance/m2-acceptance.md` | Created in T01; each task adds its rows |
| `backend/src/auth/staff-session.ts` | Created in T03: session start, cookie, token hash (revoke and sign-out come in T04) |
| `backend/src/auth/require-staff.ts` | Created in T03: the one role, session and Origin check every admin route calls |
| `backend/src/audit.ts` | Created in T03: the audit helper (takes a transaction only) |
| `backend/app/api/auth/dev/route.ts` | Created in T03: dev and ci only sign-in |
| `backend/test/api/auth.spec.ts` | Created in T03 (dev sign-in, requireStaff, audit); Google sign-in tests join in T04 |
| `backend/test/api/admin-roles.spec.ts` | Created in T03 as a skeleton; checks every admin route once T05 adds them |
| `migrations/0023_import_counts.sql` | Created in T02: import run counts and warnings |
| `backend/test/csv/fixtures/m1-export.csv` | Created in T02: M1's export of five demo products, written by M1's code (header compatibility test) |
| `backend/src/jobs/import-run.ts` | Store the counts and warnings (T02) |
| `packages/core/src/csv.ts` | `occasions` column, >3 interests warning (T02) |
| `packages/core/src/chat.ts` | Pill-tap cap from context instead of the constant 40 (T11) |
| `backend/src/csv/products.ts` | Write and export `product_occasion` (T02) |
| `backend/scripts/import-cli.ts` | Created / updated / unchanged counts, warnings (T02) |
| `backend/src/turn/handle.ts` | Pass the caps from `ops_setting` (T11) |
| `backend/src/storage.ts` | Asset keys `assets/<kind>/<uuid>` and streamed reads for `/files`; no `presign` (section 4.2) (T07) |
| `backend/src/config.ts` | Google and staff cookie settings (T04); `WFK_DEV_SIGNIN` startup refusal (T03); owner database URL for migrate (T01b) |
| `backend/src/providers.ts` | Google hosts in the egress allowlist (T04) |
| `backend/src/jobs/queue-import.ts` | Take the staff user from the session when called from the admin (T10) |
| `docker/Caddyfile` | Page CSP alongside the API one (T12) |
| `docker/compose.dev.yml` | SeaweedFS replaces MinIO; web and worker connect as `wfk_app`, not the owner (T14, finding M2F1, section 5.1) |
| `docker/compose.yml` | `database_url_owner` secret mounted only into `migrate` (T01b) |
| `docker/web.Dockerfile` | Build check that the standalone output holds `sharp`'s `@img/*` binaries (T07) |
| `backend/package.json` | Runtime dependencies `jose` (T04) and `sharp` (T07); dev dependency Playwright (Q-M2-4) |
| `backend/scripts/db.ts` | Migrate as the owner (`DATABASE_URL_OWNER`); install and upgrade the pg-boss schema (T01b) |
| `backend/worker/index.ts` | pg-boss with `migrate: false` as `wfk_app` (T01b) |
| `backend/test/helpers/test-db.ts` | Template migrated as owner, suites connect as app role (T01b) |
| `backend/test/unit/storage.spec.ts` | SigV4 round trip against SeaweedFS (T14) |
| `backend/scripts/dev-app-role.ts` | Created in T14: dev Compose creates `wfk_app` if missing (dev only) |
| `backend/test/unit/dev-app-role.spec.ts` | Created in T14: refusals, existing role untouched, server-side quoting |
| `backend/app/api/admin/stages/route.ts` | Created in T05: stage moves, publish, unpublish (`requireStaff` first; one transaction with the status log and one audit row) |
| `backend/app/(staff)/layout.tsx` | Created in T05: root layout of the staff route group (the parent pages get their own in T12), with `staff.css` |
| `backend/app/(staff)/admin/layout.tsx` | Created in T05: admin shell; sign-in notice and the dev sign-in form when there is no session |
| `backend/app/(staff)/admin/page.tsx` | Created in T05: pipeline board (with `pipeline-board.tsx`, the client part) |
| `backend/src/admin/stages.ts` | Created in T05: the move rules (B3 skip reason, approver for publish and unpublish); the gate stays the SQL trigger |
| `backend/src/admin/pipeline.ts` | Created in T05: the board's one query (`publish_gate()` rows, `product_visible`) |
| `backend/test/api/admin-catalogue.spec.ts` | Created in T05 (board data, stage moves); the editor, publish, evidence and occasions join it in T06 to T08 |
| `backend/tsconfig.json` | DOM libraries and `.tsx` files, for the first pages (T05) |
| `backend/tsconfig.build.json` | The same, for `next build` (T05) |
| `backend/.env.example` | `WFK_APP_PASSWORD` for dev Compose (T14) |
| `docs/curation/import-dry-run.md` | Note that later runs use SeaweedFS (T14) |
| `providers.md` | Google hosts; Google data fields; Docker Hub row: `seaweedfs` replaces `minio` |
| `docs/curation/README.md` | Occasions column; brands screen replaces `brands.sql` |
| `docs/curation/brands.sql` | Marked as the fallback for when the screen is unavailable (T09) |
| `docs/runbooks/deploy.md` | First owner, OAuth secret rotation (T13); create the two database roles, rotate a role password, pg-boss upgrades run in migrate (T01b) |
| `.github/workflows/ci.yml` | Playwright browser tests (Q-M2-4); SeaweedFS service container (T14); Postgres roles (T01b) |

### Files to create (M2)

| File | Purpose |
| --- | --- |
| `migrations/0024_four_eyes.sql` | Approval triggers and the owner override (T08) |
| `backend/src/auth/google.ts` | Google sign-in and token checks |
| `backend/app/api/auth/google/start/route.ts` | Sign-in start |
| `backend/app/api/auth/google/callback/route.ts` | Sign-in callback |
| `backend/app/api/auth/signout/route.ts` | Sign-out |
| `backend/app/api/admin/products/[id]/route.ts` | Editor writes |
| `backend/app/api/admin/assets/route.ts` | Uploads |
| `backend/app/files/[assetId]/route.ts` | Signed downloads |
| `backend/app/(staff)/admin/p/[id]/page.tsx` | Product editor |
| `backend/app/(staff)/admin/brands/page.tsx` | Brands and authorisations |
| `backend/app/(parent)/page.tsx` | Parent chat page |
| `backend/app/(parent)/p/[id]/page.tsx` | Parent product page |
| `backend/scripts/staff-add.ts` | Add the first owner |
| `backend/test/api/assets.spec.ts` | Upload and download tests |

---

## 10. M3, M4 and pre-launch outline

| Milestone | Main tasks | Depends on | Rough size |
| --- | --- | --- | --- |
| M3 | Parent Google sign-in (same code as staff, role `parent`), saved items, history (slots and product ids only), "Delete my account", consent records (the `declaration` method is a placeholder and the UI says so), child profiles behind the flag (off in production; `0019` already deletes profiles on withdrawal), wishlists with random share codes, the remaining parent pages | M2 auth, parent UI lane | 2 to 3 weeks |
| M4 | Fetcher with the SSRF guard (core `ssrf.ts` exists), adapters and fixtures, regression in CI, weekly refresh and the diff queue screen, scraper database role with column grants (on the M2 role pattern; the app role itself moved to M2-T01b), model hardening and eval, Anthropic A1 to A3 closed, launch checklist | M2 admin | 3 to 4 weeks |
| PL-1 | **Occasion matching** (pre-launch, from D3): search matches `product_occasion` when a parent names an occasion. This needs a core change in `packages/core/src/rank.ts` and `chat.ts`, occasion data on demo products, new parity cases at offsets 0, +10 and +26, and an explicit, approved change to the parity baseline | M2-T02 (occasions stored), **owner approval before it starts** | M, about 4 days |

Each gets its own plan and confirmation before it starts. PL-1 is not in the M2, M3 or M4 totals.

---

## 11. Risks and mitigations

| # | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| R1 | The Google project arrives late | Medium | Medium | Dev-only sign-in lets admin work continue (never outside dev and CI, section 2.7); T04 is off the critical path until staging |
| R2 | The demo admin pages are built on `localStorage` and port slower than estimated | High | Medium | Port screen by screen, writes rewritten as API routes; pipeline and editor first; the rest can slip to M3 without blocking publishing |
| R3 | A second copy of gate or visibility logic creeps into the admin UI | Medium | High | The gate view renders `publish_gate()` rows only; a test fails if admin code imports `@wfk/core/gate` |
| R4 | Chat text leaks into an admin screen, log or audit row | Low | High | Coded data only by design; canary privacy test across every table and response |
| R5 | A staff account is taken over | Low | High | Google sign-in only, verified email, allowlist checked every request, short sessions, owner revoke, audit of every action |
| R6 | Self-approval with a small team | Medium | Medium | Four-eyes trigger (D2); owner override in SQL, one audited row per use, owner only (section 3.4) |
| R7 | The client's S3 provider differs from SeaweedFS (SigV4 details, content types) | Medium | Low | Staging bucket from the client early; downloads are already streamed through the backend, so presign support is not needed |
| R9 | The role split misses a grant and something fails only in staging | Medium | Medium | All suites run as `wfk_app` in CI; the schema test needs a grant decision for every table |
| R10 | `sharp`'s native binaries do not match the server's CPU or are missing from the standalone output | Low | Medium | Build check in `web.Dockerfile` (T07); images built for the server's architecture |
| R8 | Parent page CSP or caching breaks the chat at Cloudflare | Medium | Medium | Security test on headers; staging behind Cloudflare before production; `no-store` on the chat page |

---

## 12. Open questions for me

Only questions that block part of the plan. Each has a recommendation.

**Decisions (decided 2026-12-15; see "Decisions recorded" below)**

**D1. Google sign-in.** Decided: our own flow and session store, with ID tokens verified by `jose` (section 2.6).

**D2. Four-eyes approvals at launch.** Decided: yes, in SQL, with the owner override (section 3.4).

**D3. Occasions in M2.** Decided: store only. Matching is the pre-launch task PL-1 (section 10), which needs the
owner's approval before it starts.

**Other open questions**

**Q-M2-1. Who is the first owner on staging and on production?** Client question; the owner is asking the
client. Production's first owner will be the client's person. Needed for `staff:add` in T13.

**Q-M2-2. Who approves evidence on the client side?** Client question; the owner is asking the client. Two people
are needed for D2. Until then the owner override is the only way one person can approve.

**Q-M2-3. Session lengths.** Decided: 12 hours absolute, 2 hours idle.

**Q-M2-4. Browser tests.** Decided: Playwright (new dev dependency), in CI only, for the flows in section 7.

**Carried from M1:** Q6 (Schedule B1 text; load targets PROVISIONAL), Q7 items A1 to A3 (Anthropic retention,
region, zero retention).

### Decisions recorded

| Item | Decision | Where it changed the plan |
| --- | --- | --- |
| D1 | Own flow and sessions; `jose` for ID token checks; JWKS fetched through the egress fetch | 2.6, T04, files to change |
| D2 | Four-eyes in SQL; owner override with reason and one audit row, tied to the transaction | 3.4, 5, T08, `staff.spec.ts` |
| D3 | Store occasions only; PL-1 "occasion matching" before launch, with its own parity cases and owner approval | 3.3, 10 |
| Q-M2-3 | 12 hours absolute, 2 hours idle | 2.2 |
| Q-M2-4 | Playwright, CI only | 7, CI |
| Edit 1 | Role split moved from M4 into M2 as T01b (M, about 4 days) | 5.1, 9, 10 |
| Edit 2 | Dev sign-in: startup refusal and a 404 test in staging and production | 2.7, 7 |
| Edit 3 | `sharp` with pixel limits and a decompression-bomb test; evidence streamed with `attachment` and `nosniff` | 4.1a, 4.2, 7 |
| Edit 4 | Sign-out POST-only, in the role and Origin test | 2.2, 7 |
| Edit 5 | Balanced split, per-task days, totals and the assumptions behind them | 9.2 |
| Edit 6 | SeaweedFS for dev and CI (T14); LocalStack and MinIO checked and cited | 8.1 |
| Edit 7 | F38 corrected to F33 in the production plan | `plans/production-backend-plan.md` section 9 |

---

## 13. Findings

Found while planning M2 and during the Phase 1 dry run. Not fixed unless the row says so. File references are to the
current tree.

| # | Finding | Where |
| --- | --- | --- |
| M2F1 | The `minio/minio` and `minio/mc` images were refused on 2026-12-14 by Docker Hub ("repository does not exist or may require 'docker login'") and by quay.io (401). The dev Compose file names them, so `--profile dev` may not start on a fresh machine. The curation dry run used LocalStack instead. **Resolved in the plan:** MinIO is archived and LocalStack needs a token (section 8.1); task M2-T14 moves to SeaweedFS. | `docker/compose.dev.yml` lines 52 and 67; `providers.md` Docker Hub row; `docs/curation/import-dry-run.md` |
| M2F2 | Re-importing an unchanged export prints "10 rows applied" although nothing changes; the import job already knows created, updated and unchanged. | `backend/scripts/import-cli.ts`; `backend/test/csv/import.spec.ts` "round trip" |
| M2F3 | The production plan's M3 text cites "finding F38" for consent withdrawal; there is no F38. The finding is F33, fixed by `0019_consent_withdrawal.sql`. **Fixed** on 2026-12-15 in the production plan text. | `plans/production-backend-plan.md` section 9, M3 |
| M2F4 | Caddy sends `Content-Security-Policy: default-src 'none'` for every response, which is right for the APIs but would block the parent and admin pages. | `docker/Caddyfile` line 21 |
| M2F5 | `audit_log` can be updated and deleted, and the app connects with one database role that owns every table. **Planned:** append-only triggers in `0021` (T01), role split in T01b. | `migrations/0013_catalogue_state.sql`; `backend/src/config.ts` (`DATABASE_URL`) |
| M2F6 | The `asset` table says documents are served by signed URLs, but `storage.ts` has no presign function yet. **Resolved in the plan:** documents are streamed through `/files/:assetId` (section 4.2), so no presign is needed; `0021` corrects the column comment. | `migrations/0005_users_assets_consent.sql` line 15; `backend/src/storage.ts` |
| M2F7 | Occasions are stored in `product_occasion` but nothing reads them: core ranking treats an occasion as a gift query, and the demo's `Product` type has no occasions. The client README states this; matching is the pre-launch task PL-1 (D3). | `packages/core/src/rank.ts` `pickReason`; `packages/core/src/chat.ts` occasion act; `docs/curation/README.md` |
| M2F8 | The importer accepts up to 10 interests per product while the curation rule is at most 3; M2-T02 adds a warning. | `packages/core/src/csv.ts` `MAX_INTERESTS`; `docs/curation/curation-guide.md` |
| M2F9 | `providers.md` lists the Google display name among the fields sent; with scopes `openid email` it is not requested, and `0020` removed the column. | `providers.md` Google row |
| M2F10 | Carried open: F16 (claim warning at edit time; section 3.2) and F23 (caps from `ops_setting`; M2-T11). | `plans/production-backend-plan.md` 15.1 |
