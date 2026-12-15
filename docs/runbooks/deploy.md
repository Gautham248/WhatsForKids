# Deploy runbook

How to put the backend on a server and keep it updated. The same steps serve staging and production; the differences
are listed at the end. Plan sections 3 and 10.3 to 10.5.

Throughout, `$C` means the Compose command for one environment (`<env>` is `staging` or `production`):

```sh
C="docker compose -f docker/compose.yml --env-file /etc/wfk/<env>.env -p wfk-<env>"
```

## What you need

- A Linux server in an India region with Docker Engine and the Compose plugin (the provider is the client's choice,
  open question Q9). A copy of the repository's `docker/` folder on it (`git clone`, or copy that folder only).
- The site's domain on Cloudflare, with a proxied (orange cloud) `A`/`AAAA` record for the hostname pointing at the
  server.
- An S3-compatible bucket (Q9) with a lifecycle rule that deletes objects under `backups/` after 30 days.
- Read access to the container images: `ghcr.io/<owner>/wfk-{web,worker,backup}`, pushed by CI for every commit on
  `main` and tagged with the commit sha. If the packages are private: `docker login ghcr.io` with a token that can read
  packages.

## First time on a server

1. **Firewall.** Allow 22 (from your own addresses), 80 and 443 only. Caddy refuses any request that does not come
   from Cloudflare, but the firewall is the first line.
2. **Secrets.** Create the files described in [secrets.md](secrets.md) under `/etc/wfk/secrets/` (mode 600, owner
   root). Every file Compose lists must exist; a service you do not use yet gets an empty file.
3. **Env file** `/etc/wfk/<env>.env`, mode 600, non-secret settings only:

   ```sh
   WFK_ENV=production                     # or staging
   IMAGE_REGISTRY=ghcr.io/<owner>
   IMAGE_TAG=<commit sha from CI>
   SITE_ADDRESS=<hostname>                # e.g. staging.<domain>
   PARSER_MODEL_ENABLED=0                 # 1 only once the Anthropic key is in place and the client agreed (Q7)
   S3_ENDPOINT=https://<endpoint>
   S3_BUCKET=<bucket>
   S3_REGION=<region>
   CLOUDFLARE_ZONE_ID=<32 hex characters> # with the purge token; leave all three unset to skip cache purges
   PUBLIC_ORIGIN=https://<hostname>
   BACKUP_HEARTBEAT_URL=<url>             # optional; the heartbeat service's ping URL (Q9)
   ```

4. **TLS.** Caddy gets its certificate from Let's Encrypt through Cloudflare. For the first issuance set the zone's
   SSL/TLS mode to **Full** and leave **Always Use HTTPS** off, start the stack (step 6), and wait for
   `certificate obtained successfully` in `$C logs caddy`. Then switch the mode to **Full (strict)** and turn
   Always Use HTTPS on. (Not yet tried on the real zone: confirm on the first staging deploy and correct this step if
   Cloudflare behaves differently.)
5. **Database.** Pull, start Postgres, create the app role (see "Database roles" below), and create the schema with
   the environment fixed in the database:

   ```sh
   $C pull
   $C up -d postgres
   $C exec -T postgres psql -U wfk -d wfk -v ON_ERROR_STOP=1 \
     -c "CREATE ROLE wfk_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '<app password>'"
   $C run --rm migrate node --import tsx scripts/db.ts init --env <env>
   ```

   `init` refuses to change the environment of a database that already has one. It also installs pg-boss's schema
   and creates the worker's queues as the owner, and grants `wfk_app` its runtime rights.
6. **Start everything:** `$C up -d`. Then check:

   ```sh
   $C ps                                            # every service running, web healthy
   $C exec web wget -qO- http://127.0.0.1:3100/api/health   # {"ok":true,"db":"up",...}
   curl -sI https://<hostname>/api/health           # through Cloudflare: 200, strict-transport-security present
   ```

7. **Backups.** Run one now and check it landed: `$C run --rm -e BACKUP_NOW=1 backup`, then do a
   [restore drill](restore-drill.md) before go-live.
8. **Monitoring.** Point the uptime check at `https://<hostname>/api/health` (Q9).

## Every deploy

1. Wait for CI to pass on the commit and push its images (the `images` job, `main` only).
2. Set `IMAGE_TAG=<new sha>` in `/etc/wfk/<env>.env`. If the release changed anything under `docker/` (for example
   a new secret in `compose.yml`), replace the server's `docker/` folder with the release's first, and create any new
   secret file it lists.
3. Run:

   ```sh
   $C pull
   $C run --rm migrate        # applies new migrations; refuses if an applied migration's file changed;
                              # upgrades pg-boss's schema if the new image has a newer pg-boss (see below)
   $C up -d web worker
   ```

4. Check `/api/health` shows the new version and `$C logs --since 5m web worker` shows no `"level":"error"` lines.

Migrations only ever add (plan 4.1), so the old images keep working on the migrated schema while the new ones start.

## Database roles

Two roles (plans/m2-plan.md 5.1, migration `0022`):

| Role | Secret file | Used by | Can |
| --- | --- | --- | --- |
| `wfk` (the `POSTGRES_USER` of the Postgres container, the owner) | `database_url_owner` | `migrate`, `backup` only | Everything: owns every table, function and trigger |
| `wfk_app` | `database_url` | `web`, `worker` | Read and write the tables granted to it; `SELECT` and `INSERT` only on `audit_log`; no DDL; cannot drop or disable a trigger |

- **Create `wfk_app`** once per server, before the first `init` (step 5 of "First time on a server"). Generate the
  password with `openssl rand -base64 24 | tr -d '/+='`. `database_url` is then
  `postgres://wfk_app:<app password>@postgres:5432/wfk` and `database_url_owner` is
  `postgres://wfk:<postgres password>@postgres:5432/wfk` ([secrets.md](secrets.md)).
- **Existing server, moving to the split** (the deploy of the first release with `0022`). Do it as one deploy, in
  this order. The old release's `migrate` reads `database_url` and has no `database_url_owner`, so once
  `database_url` names `wfk_app` it fails with `permission denied for schema public`: the new release's `docker/`
  folder and images must be in place before `migrate` runs.
  1. Create `wfk_app` with the `CREATE ROLE` command in step 5 of "First time on a server" (`$C` still works).
  2. Write `database_url_owner` with the current `database_url` contents (it is the owner's URL until now), then
     write the new `database_url` for `wfk_app`. Both files mode 600, as in [secrets.md](secrets.md).
  3. Replace the server's `docker/` folder with the new release's, set `IMAGE_TAG` to the new sha, `$C pull`.
  4. `$C run --rm migrate`, then `$C up -d --force-recreate web worker`.

  The migration refuses to run if `wfk_app` does not exist. Check the result:
  `$C exec -T postgres psql -U wfk -d wfk -c "SELECT usename, application_name, count(*) FROM pg_stat_activity WHERE datname = 'wfk' GROUP BY 1, 2"`
  should show `web` and `worker` connected as `wfk_app` only.
- **Rotate a role's password:** `$C exec -T postgres psql -U wfk -d wfk -c "ALTER ROLE wfk_app PASSWORD '<new>'"`,
  update `database_url`, then `$C up -d --force-recreate web worker`. Connections already open keep working with the
  old password, but every new connection needs the new one, so recreate straight away. For `wfk`, see
  [secrets.md](secrets.md) "Rotation".
- **pg-boss upgrades** run in `migrate`, never in the worker. The worker starts pg-boss with `migrate: false` and
  stops with an error if its schema is older than the library: run `$C run --rm migrate` first, as in every deploy.
  `migrate` waits for pg-boss's background index builds and fails if one fails.
- **A new table** gets no app rights by default. Its migration grants them, and `staff.spec.ts` fails until it does.
- Known limit: the owner is also the Postgres superuser of this container. Running migrations as a separate
  non-superuser owner is a later hardening step, not part of M2.

## Rollback

Set `IMAGE_TAG` back to the previous sha and run `$C up -d web worker`. Do not run `db.ts down` on a live database;
migrations are written so the previous release still runs on the newer schema. If a migration itself is wrong, the
fix is a new forward migration.

## Routine jobs

- **Cloudflare address list.** Cloudflare publishes its ranges at `https://www.cloudflare.com/ips-v4` and `-v6`.
  Monthly, run `docker/refresh-cloudflare-ips.sh` on a workstation; if `docker/cloudflare-ips.caddy` changes, commit
  it, copy it to the server and run `$C restart caddy`. A stale list blocks visitors routed through a new range.
- **Restore drill** monthly: [restore-drill.md](restore-drill.md).
- **Secrets rotation:** [secrets.md](secrets.md).

## Staging only

- Its own server or its own project name and env file (`-p wfk-staging`), its own database and bucket, and its own
  hostname behind Cloudflare Access (team only).
- Demo data (hand-made plus synthetic; refused in production by the synthetic guard):
  `$C run --rm migrate node --import tsx scripts/load-demo-data.ts`
- Load tests: [load-test.md](load-test.md).
