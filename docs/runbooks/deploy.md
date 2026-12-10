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
5. **Database.** Pull, start Postgres, and create the schema with the environment fixed in the database:

   ```sh
   $C pull
   $C up -d postgres
   $C run --rm migrate node --import tsx scripts/db.ts init --env <env>
   ```

   `init` refuses to change the environment of a database that already has one.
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
2. Set `IMAGE_TAG=<new sha>` in `/etc/wfk/<env>.env`.
3. Run:

   ```sh
   $C pull
   $C run --rm migrate        # applies new migrations; refuses if an applied migration's file changed
   $C up -d web worker
   ```

4. Check `/api/health` shows the new version and `$C logs --since 5m web worker` shows no `"level":"error"` lines.

Migrations only ever add (plan 4.1), so the old images keep working on the migrated schema while the new ones start.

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
