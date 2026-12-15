# Client accounts checklist

The client creates and owns every account below, in the client organisation's name, billed to the client (decision
Q9). We never create them, never hold the owner login, and never receive passwords. When an account is ready, invite
the named developer with the smallest role that does the job, and keep the master copy of every key in the client's
password manager. Keys are put on the server as described in `docs/runbooks/secrets.md`, never sent by chat or
email.

Prices are not listed here: they change, and this checklist only names what is needed. Check each provider's own
pricing page when choosing, and write the plan and monthly cost in the "Chosen" column.

Every provider here is also listed, with the data it receives, in `providers.md`. Adding one means adding it there.

| # | Account | Needed for | What to create | What to give the developer | Chosen (plan, cost, date) |
| --- | --- | --- | --- | --- | --- |
| 1 | Domain registrar | M1 staging | The site's domain, in the client's name | Nothing; point its nameservers at Cloudflare (row 2) | |
| 2 | Cloudflare (free plan is enough to start) | M1 staging | Account; add the domain; proxied `A` record for the site's hostname | Member access to the one zone; an API token limited to **Zone, Cache Purge, Purge** on that zone | |
| 3 | VPS host, **India region** | M1 staging, then production | One Linux server per environment (staging, production), Docker Engine and the Compose plugin | SSH access for the deploy user (public key from the developer) | |
| 4 | S3-compatible object storage (India region preferred) | M1 staging (CSV import, photos, evidence, nightly backups) | One bucket per environment; a lifecycle rule deleting `backups/` objects after 30 days | An access key limited to that one bucket | |
| 5 | Anthropic (Claude API), organisation account | Turning on the chat model (it stays off until then) | Organisation; a workspace for this product; an API key | The key, written to the server only | |
| 6 | Google Cloud project for Sign in with Google | M2 (staff login; parent login later) | OAuth consent screen and a web client id | The client id and secret, written to the server only | |
| 7 | GitHub organisation | Now | The repository's home; Actions enabled; packages (`ghcr.io`) for the container images | Developer access to the repository; a read-only packages token for the server if the images are private | |
| 8 | Uptime and heartbeat service | M1 staging | An uptime check on `https://<host>/api/health`; a heartbeat URL for the nightly backup | The heartbeat URL (`BACKUP_HEARTBEAT_URL`) | |
| 9 | Email sender for alerts | When alert emails are built (not in M1 code yet) | A sending domain or address for alert emails | SMTP or API credentials, written to the server only | |
| 10 | Vercel (optional) | The clickable demo only | A project for the demo | Member access | |

## When the bucket is ready (row 4)

- [ ] Test an encrypted backup on the real bucket: `$C run --rm -e BACKUP_NOW=1 backup` with the default
  `BACKUP_SSE=AES256`, then check the object is listed as encrypted. Not yet proven: SeaweedFS, used for local
  checks, refuses server-side encryption, so the local run used `BACKUP_SSE=none`. If the provider refuses it too,
  agree with the client whether to rely on the provider's default encryption at rest instead.

## Questions for Anthropic before the model is switched on

Send these from the client's organisation account (decision Q7). Write the answers into `providers.md`, items A1 to
A3, and the draft notice in `docs/legal-drafts/privacy-notice-model-provider.md`.

- [ ] **Ask Anthropic about zero data retention (ZDR) for the client's organisation.** Anthropic's documentation
      says ZDR is arranged per organisation through its sales team. Until Anthropic confirms it in writing, nobody
      may say or write that chat messages are not retained.
- [ ] Ask how long API inputs and outputs are kept by default for this organisation (Anthropic's own pages differ;
      `providers.md` records 30 days until confirmed).
- [ ] Ask which region processes the requests, and whether India or another region can be required.
- [ ] Confirm the Commercial Terms apply (inputs not used for training).

## Before production

- [ ] Every row above has a "Chosen" entry with the plan and cost the client approved.
- [ ] The client, not the developer, is the owner on every account, with a second owner or recovery contact.
- [ ] Two-factor login is on for every account.
- [ ] Every key handed over is limited to this product (one bucket, one zone, one workspace).
- [ ] The privacy notice wording for the model provider is approved by the client's counsel.
