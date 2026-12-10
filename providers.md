# Outbound dependencies (hard constraint 9)

Every outside service What's for Kids sends data to. First draft from the production plan (section 10.6); rows marked
Q9 are filled in when the client chooses the provider.

**Backend egress hosts** lists the hosts backend code may call over HTTP. `backend/src/egress.ts` blocks every other
host, and `backend/test/unit/providers.spec.ts` fails if this column and `backend/src/providers.ts` disagree. A
provider the backend never calls directly has `—`.

| Provider | Purpose | Data fields sent | Region | Retention | Deletion | Backend egress hosts |
| --- | --- | --- | --- | --- | --- | --- |
| VPS host (client chooses, India region; Q9) | Runs web, worker, Postgres, Caddy | Everything in the database | India (required) | Until the client deletes the server | Client deletes server and volumes | — |
| Cloudflare (free) | DNS, TLS, CDN cache, bot and rate limiting; cache purge API | Requests: IP, headers, URLs (no bodies cached for POST); purge calls: product page URLs | Global edge | Per Cloudflare policy; no logs export on free plan | Purge cache; close account | `api.cloudflare.com` |
| Object storage (S3-compatible; client chooses, Q9) | Evidence PDFs, photos, CSV uploads, nightly dumps | Files; dumps contain the whole database | Prefer India | Dumps 30 days (lifecycle); others until deleted | Lifecycle rule; delete bucket | from `s3Endpoint` |
| Anthropic (Claude Haiku 5.5) | Reads chat messages the rules cannot | The new message (≤300 chars) and current coded slots | Per Anthropic | Per Anthropic API terms (Q7) | Per Anthropic terms | `api.anthropic.com` |
| Google (Sign in with Google, M2) | Login | Google subject id, email, name | Global | Account lifetime | Account deletion | — |
| GitHub | Code, CI, container images (GitHub Container Registry, `ghcr.io`) | Source code, CI logs, built images (code only: no secrets, no production data) | Global | Repo lifetime; images until deleted | Delete repo and packages | — |
| Let's Encrypt (via Caddy) | TLS certificate for the site's hostname | The hostname; an ACME account key made by Caddy | US | Issued certificates are published in public Certificate Transparency logs (permanent) | Cannot be deleted from the logs; stop by removing Caddy's certificate | — |
| Docker Hub | Base images pulled when images are built and when the server deploys (`node`, `postgres`, `caddy`, `minio` in dev) | Image names; the puller's IP address | Global | Per Docker | Not applicable (nothing stored by us) | — |
| npm registry | Packages installed when CI and image builds run `npm ci` | Package names and versions; the builder's IP address | Global | Per npm | Not applicable (nothing stored by us) | — |
| Vercel | Hosts the demo only | Demo traffic; optional model key for the demo | Global | Per Vercel | Delete project | — |
| Uptime and heartbeat service (client chooses, Q9) | Alerts: uptime check of `/api/health`; heartbeat pings from the backup container (`BACKUP_HEARTBEAT_URL`) and the disk check | Health URL status; a bare ping (no body, no data) | Filled in when chosen (Q9) | Filled in when chosen (Q9) | Delete account | — |
| Email sender (client chooses, Q9) | Alert emails | Alert text (no personal data) | Filled in when chosen (Q9) | Filled in when chosen (Q9) | Delete account | — |
| Sentry (optional, not in M1) | Error reports | Stack traces, scrubbed (no bodies, no cookies) | Choose EU/US | 30-90 days | Delete project | — |

Only backend code is covered by the egress allowlist. The other containers reach out as follows, all listed above: the
backup container to object storage and the heartbeat URL; Caddy to Let's Encrypt; the server to GitHub's registry and
Docker Hub when it pulls images. Nothing on the server calls the npm registry; CI and image builds do.

`s3Endpoint` is the `S3_ENDPOINT` setting (`backend/src/config.ts`); plain http is allowed for it only outside
production (MinIO in dev). Google sign-in (M2) and the email sender get hosts here when their code is written.
