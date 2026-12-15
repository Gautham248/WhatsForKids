# M2 acceptance (plans/m2-plan.md)

One row per M2 behaviour. Each row names the automated test that checks it on every CI run, so the staging pass
confirms the deployed system and does not discover the logic for the first time. Rows are added by the task that
builds the behaviour; a row with no test yet is marked **to do** with its task.

**Status (2026-12-15): updated in M2-T06b.** The T01, T01b, T02, T03, T05, T06a, T06b and T14 rows have tests, and so does
sign-out (taken from T04). Not yet run on staging,
which still needs the client's server, Google OAuth client and bucket (Q9, A1).

## How to run it

To be written in M2-T13, after the deploy runbook gains the staff steps (first owner, database roles, OAuth
secret).

## Checks

| ID | Behaviour | Check on staging | Covered locally by | Staging result |
| --- | --- | --- | --- | --- |
| S1 | Staff allowlist holds one row per lower-case email, staff roles only | `staff:add` twice with the same email in another case: second refused | `backend/test/schema/staff.spec.ts` "staff_allowlist" | |
| S2 | Staff sessions store only the SHA-256 of the token | `SELECT octet_length(id) FROM staff_session` is 32 for every row; no other binary or text column | `staff.spec.ts` "staff_session" | |
| S3 | Session lengths are 12 hours absolute and 2 hours idle, adjustable within limits | `SELECT staff_session_hours, staff_idle_minutes FROM ops_setting` | `staff.spec.ts` "ops_setting session lengths" | |
| S4 | The audit log refuses UPDATE, DELETE and TRUNCATE | each statement as the app role: permission denied; as the owner: "audit_log is append-only" | `staff.spec.ts` "audit_log is append-only" | |
| S5 | A user with audit rows cannot be deleted; a user without them can | delete a test staff user who has acted: refused on the foreign key | `staff.spec.ts` "audit_log and app_user deletion" | |
| S6 | The app role cannot drop or disable triggers, run DDL, or change the audit log | as `wfk_app`: `DROP TRIGGER`, `ALTER TABLE audit_log DISABLE TRIGGER ALL`, `CREATE TABLE` all refused | `staff.spec.ts` "the app role"; every suite runs as `wfk_app` | |
| S7 | `/api/auth/dev` returns 404 in staging and production; the server refuses to start with `WFK_DEV_SIGNIN=1` there | `curl -i -X POST https://<staging>/api/auth/dev`: 404, no `Set-Cookie`; `$C run --rm -e WFK_DEV_SIGNIN=1 worker node --import tsx scripts/check-startup.ts`: exit 1, log names `WFK_DEV_SIGNIN` | `backend/test/api/auth.spec.ts` "/api/auth/dev is not served outside dev and ci"; `startup.spec.ts` "the dev-only sign-in switch at startup"; `config.spec.ts` | |
| S8 | Google sign-in, sign-out (POST only), allowlist and role checks on every admin route | sign in as a curator, an approver and a non-staff account; "Sign out", then reuse the old cookie: 401 | Sign-out: `auth.spec.ts` "POST /api/auth/signout", `admin-roles.spec.ts` (every role). Google sign-in: **to do** (M2-T04) | |
| S12 | Admin writes are refused from another origin or without a JSON body; sessions end on revoke, expiry, 2 hours idle or removal from the allowlist; a role change applies on the next request | `curl` a write with `Origin: https://example.org`: 403 | `auth.spec.ts` "requireStaff" (Google sign-in itself is S8) | |
| S13 | An encrypted backup uploads to the real bucket | `$C run --rm -e BACKUP_NOW=1 backup` with the default `BACKUP_SSE=AES256`; the object is listed as encrypted | Not locally: SeaweedFS refuses server-side encryption, so the local run used `BACKUP_SSE=none` (client checklist, "When the bucket is ready") | |
| S14 | CSV: `occasions` column imported and exported; M1 files still import and leave occasions alone (until retired after this acceptance); more than 3 interests warns but imports; the result says created, updated, unchanged | import `examples/sample-products.csv`, then an export, then the export unchanged: `created 10`, then `unchanged 10` with no catalogue version change | `packages/core/test/csv.spec.ts` "occasions column and header forms", "more than 3 interests"; `backend/test/csv/import.spec.ts` "occasions column, header compatibility and result counts" (with the committed M1 export); `jobs.spec.ts` counts and warnings | |
| S15 | Local S3 and dev roles: `--profile dev` starts on a clean machine with SeaweedFS, web and worker as `wfk_app`; our SigV4 signing works against SeaweedFS and a wrong secret, stale date or altered body is refused | dev only (staging uses the client's bucket, row S13): `docker compose --env-file backend/.env -f docker/compose.dev.yml --profile dev up`, then `pg_stat_activity` shows only `wfk_app` for web and worker | `backend/test/unit/storage.spec.ts` "SigV4 round trip against a real S3 server" (SeaweedFS service in CI); `dev-app-role.spec.ts` | |
| S16 | Pipeline board and stage moves: signed-in staff see every product by stage with SQL's gate counts and live state; a move writes the status, one status-log row and one audit row in one transaction; skips need a reason; only approvers publish or unpublish; a failing publish is refused by the SQL gate with its own labels and writes nothing; no admin code imports the TypeScript gate | as a curator and an approver on staging: move a product one stage, try a skip without a reason (400), try to publish as the curator (403) and as the approver on a product that fails the gate (409, the failing checks listed); `audit_log` has one row per successful move | `backend/test/api/admin-catalogue.spec.ts`; `admin-roles.spec.ts` (every admin route: 401, cross-site 403, 415, a lowest role) | |
| S17 | Product editor (T06a): details, interests (more than 3 saves with a warning), occasions and the purchase route with its disclosure are saved by curators, each save one audit row with the changed fields only, an unchanged save writes nothing; unknown vocabulary, bad ages or URLs are refused and write nothing; the gate view is the rows of `publish_gate()`; a refused publish lists every failing check; "What we checked" shows only current records (no record, no line); board names open the editor and a move confirms with a link that shows the tile past the column cut-off | as a curator: edit a product, tick 4 interests (warning), add a route; as an approver: publish a product failing several checks (409, each listed); publish a complete one and open `/api/products/<id>` | `admin-catalogue.spec.ts` (editor, purchase route, publish and product page); `admin-roles.spec.ts` (the two new routes) | |
| S18 | Copy drafts (T06b): staff save editorial profile drafts and draft reason lines; an approved version or line is never changed here (the next save starts a new draft version; an approved line is refused with 409); an interest line needs a known interest; every save answers with the restricted claims its text asserts and which have no current evidence, from `claims_in_texts()` and `evidence_current`; one audit row per change, none for an unchanged save; approving is M2-T08 | as a curator on a live product: save a draft that says "certified non-toxic" (warning names Safety compliance; the product stays live); add a line with "BPA-free" (same warning) | `admin-catalogue.spec.ts` "PUT /api/admin/products/:id/profile", "reason lines"; `admin-roles.spec.ts` (the three new routes) | |
| S9 | Four-eyes approvals, with the owner override | approve own evidence as approver (refused), as owner with reason (allowed, one audit row) | **to do** (M2-T08) | |
| S10 | Evidence downloads stream as attachments with `nosniff`, never buffered | `curl -sI` on `/files/<id>` with a staff cookie | **to do** (M2-T07) | |
| S11 | Photo uploads: metadata removed, pixel limits, decompression bomb refused | upload the bomb fixture: 413 | **to do** (M2-T07) | |

## New dependencies and licences

| Package | Use | Licence | Added in |
| --- | --- | --- | --- |
| `jose` | Verify Google ID tokens | MIT | M2-T04 (not yet added) |
| `sharp` | Re-encode photos | Apache-2.0; bundles libvips, LGPL-3.0 | M2-T07 (not yet added) |
| `@playwright/test` | Browser tests, CI only (dev dependency) | Apache-2.0 | Q-M2-4 (not yet added) |

## Sign-off

To be filled in after the staging run (M2-T13).
