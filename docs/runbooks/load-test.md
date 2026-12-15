# Load test runbook (B1)

Measures the backend against the targets in plan 11.8 with `backend/test/load/chat.js` (k6). Run it on staging, or on
the Compose stack on a server of the production size, never against production.

**PROVISIONAL targets** until the client sends the Schedule B1 text (open question Q6; nothing here is a B1 number): no errors; p95 of `POST /api/chat/turn` at most 800 ms for
rules-only turns; the catalogue snapshot rebuilt at most once per version bump per process; Postgres CPU under 50%.

## Set up

1. On the staging server, add `PARSER_MODEL_SIMULATED=1` to the env file and run `$C up -d web` (`$C` as in
   [deploy.md](deploy.md)). Typed turns the rules cannot read then wait 400 ms instead of calling the model, and record
   zero cost. The app refuses this setting in production.
2. Make sure staging has demo data loaded (deploy.md, "Staging only").
3. Install k6 on the server (or a machine on the same private network), from https://grafana.com/docs/k6/.
4. The script must reach the web container directly, not through Caddy and Cloudflare: Caddy only accepts Cloudflare's
   addresses, and Cloudflare would rate-limit one machine. Publish the port for the duration of the test only, bound to
   the loopback address, for example with a one-off override file:

   ```yaml
   # /tmp/load.override.yml
   services:
     web:
       ports: ["127.0.0.1:3100:3100"]
   ```

   `$C -f /tmp/load.override.yml up -d web` (Compose accepts several `-f` files; keep `docker/compose.yml` first).

## Run

```sh
k6 run -e BASE_URL=http://127.0.0.1:3100 backend/test/load/chat.js | tee load-$(date +%F).txt
```

50 virtual users (PROVISIONAL, Q6) for 10 minutes (`-e VUS=` and `-e DURATION=` change them). Meanwhile watch Postgres CPU:
`docker stats wfk-<env>-postgres-1`.

Then once more with a catalogue version bump every 60 seconds. This statement changes no row but fires the version
trigger:

```sh
while sleep 60; do $C exec -T postgres psql -U wfk -d wfk -qc "UPDATE product SET name = name WHERE false"; done
```

Count the rebuilds afterwards: `$C logs --since 15m web | grep -c snapshot_built` should equal the number of bumps
(plus one at start-up).

k6 exits non-zero if a threshold fails (any failed request, any unexpected status, rules-only p95 over the PROVISIONAL 800 ms).

## Afterwards

Remove the override (`$C up -d web` without it), set `PARSER_MODEL_SIMULATED=0` and recreate web. Record the k6
summary, the Postgres CPU peak and the rebuild count in the acceptance document.

## Results so far

| Date | Where | Users, duration | Rules-only p95 | Model p95 | Errors | Rebuilds per bump | Postgres CPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-10 | Developer laptop (not production size), local Postgres in Docker | 50, 3 min with a bump every 60 s | 15 ms | 446 ms | 0 of 1,808 requests | 1 (3 bumps, 3 rebuilds) | not measured |

The laptop run checks the script and the rebuild sharing only; the B1 numbers must come from staging.
