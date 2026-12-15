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
| Anthropic (Claude Haiku 5.5, Claude API) | Reads the chat messages the rules cannot read and returns coded slots only (the model never writes text a parent sees) | Exactly two things per call: the parent's new message (cut to 300 characters) and the coded slots from earlier turns, plus our fixed system prompt. No session, chat, device or user id, no IP address, no cookies (`backend/src/model/haiku.ts`) | Not stated in the pages read; **to be confirmed with Anthropic** (open item A2 below) | Standard API retention: Anthropic deletes inputs and outputs within 30 days; up to 2 years if its automated trust and safety systems flag a message (open item A1). Anthropic may not train models on this content under its Commercial Terms. Zero data retention is not claimed (open item A3) | Nothing we send identifies a parent, so there is no per-person deletion request to make; Anthropic's own 30-day deletion applies. Zero data retention for the client's organisation would remove the 30-day copy (A3) | `api.anthropic.com` |
| Google (Sign in with Google, M2) | Login | Google subject id, email, name | Global | Account lifetime | Account deletion | — |
| GitHub | Code, CI, container images (GitHub Container Registry, `ghcr.io`) | Source code, CI logs, built images (code only: no secrets, no production data) | Global | Repo lifetime; images until deleted | Delete repo and packages | — |
| Let's Encrypt (via Caddy) | TLS certificate for the site's hostname | The hostname; an ACME account key made by Caddy | US | Issued certificates are published in public Certificate Transparency logs (permanent) | Cannot be deleted from the logs; stop by removing Caddy's certificate | — |
| Docker Hub | Base images pulled when images are built and when the server deploys (`node`, `postgres`, `caddy`; `chrislusf/seaweedfs` as the local S3 in dev and CI, since M2-T14) | Image names; the puller's IP address | Global | Per Docker | Not applicable (nothing stored by us) | — |
| npm registry | Packages installed when CI and image builds run `npm ci` | Package names and versions; the builder's IP address | Global | Per npm | Not applicable (nothing stored by us) | — |
| Vercel | Hosts the demo only | Demo traffic; optional model key for the demo | Global | Per Vercel | Delete project | — |
| Uptime and heartbeat service (client chooses, Q9) | Alerts: uptime check of `/api/health`; heartbeat pings from the backup container (`BACKUP_HEARTBEAT_URL`) and the disk check | Health URL status; a bare ping (no body, no data) | Filled in when chosen (Q9) | Filled in when chosen (Q9) | Delete account | — |
| Email sender (client chooses, Q9) | Alert emails | Alert text (no personal data) | Filled in when chosen (Q9) | Filled in when chosen (Q9) | Delete account | — |
| Sentry (optional, not in M1) | Error reports | Stack traces, scrubbed (no bodies, no cookies) | Choose EU/US | 30-90 days | Delete project | — |

Only backend code is covered by the egress allowlist. The other containers reach out as follows, all listed above: the
backup container to object storage and the heartbeat URL; Caddy to Let's Encrypt; the server to GitHub's registry and
Docker Hub when it pulls images. Nothing on the server calls the npm registry; CI and image builds do.

`s3Endpoint` is the `S3_ENDPOINT` setting (`backend/src/config.ts`); plain http is allowed for it only outside
production (SeaweedFS in dev and CI). Google sign-in (M2) and the email sender get hosts here when their code is written.

## Open items: model provider retention (decision Q7)

Read on 2026-12-14. Quotes are verbatim.

- **A1. Standard retention is stated two ways; confirm with Anthropic.** The privacy center says "For Anthropic API
  users, we automatically delete inputs and outputs on our backend within 30 days of receipt or generation" (exceptions:
  longer-retention features such as the Files API, a zero data retention agreement, Usage Policy enforcement, the
  law), and "We retain inputs and outputs for up to 2 years and trust and safety classification scores for up to 7
  years if your chat is flagged by our automated trust and safety systems as violating our Usage Policy."
  Source: https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data (page dated
  July 1, 2026). The API data retention page says "Conversation content (your prompts and Claude's outputs) is not
  retained by default; the exception is Covered Models, which require 30-day retention" (Covered Models are the Fable
  and Mythos 5.x families, not Haiku). Source: https://platform.claude.com/docs/en/manage-claude/api-and-data-retention.
  Until Anthropic confirms which applies to the client's organisation, this register and the privacy notice use the
  longer figure, 30 days.
- **A2. Processing region.** Neither page states where API requests are processed. Ask Anthropic; India-only
  processing is not claimed.
- **A3. Zero data retention.** "ZDR is enabled per organization; each new organization requires ZDR to be enabled
  separately by your account team" and "To request a ZDR arrangement, contact the Anthropic sales team"
  (https://platform.claude.com/docs/en/manage-claude/api-and-data-retention). It is not in place, and nothing in this
  repository claims it. The client asks for it for their own organisation (`docs/curation/client-accounts-checklist.md`).
- **Training.** "Anthropic may not train models on Customer Content from Services." (Commercial Terms, section B,
  https://www.anthropic.com/legal/commercial-terms, effective Jun 17, 2025.)
