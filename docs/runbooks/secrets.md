# Secrets runbook

Every secret is a file under `/etc/wfk/secrets/` on the server (directory mode 700, files mode 600, owner root),
mounted into containers as a Docker secret and read through the matching `<NAME>_FILE` setting. Secrets are never in
the repository, the images, the env file or the logs (`backend/src/config.ts` logs only set or unset). The client
keeps the master copy of each one in their password manager.

An empty file means "not used". Compose needs every file below to exist.

| File | Used by | How to make it |
| --- | --- | --- |
| `postgres_password` | Postgres, at first start only | `openssl rand -hex 24` |
| `database_url` | web, worker, migrate | `postgres://wfk_app:<app password>@postgres:5432/wfk` (the app role; [deploy.md](deploy.md) "Database roles") |
| `database_url_owner` | migrate, backup | `postgres://wfk:<postgres_password>@postgres:5432/wfk` (the owner) |
| `ip_hash_key` | web | `openssl rand -hex 32` (at least 32 characters; the dev key is refused) |
| `device_hash_key` | web | `openssl rand -hex 32`, different from `ip_hash_key` |
| `anthropic_api_key` | web | from the client's Anthropic console; empty until the model is switched on |
| `s3_access_key`, `s3_secret_key` | web, worker, backup | from the storage provider: a key limited to the one bucket |
| `cloudflare_api_token` | worker | Cloudflare API token with only **Zone, Cache Purge, Purge** on the one zone; empty to skip purges |

Write a file without leaving the value in shell history:

```sh
sudo install -m 600 -o root -g root /dev/null /etc/wfk/secrets/ip_hash_key
openssl rand -hex 32 | sudo tee /etc/wfk/secrets/ip_hash_key > /dev/null
```

After changing any file, recreate the containers that read it (`$C up -d --force-recreate <services>`, with `$C` as in
[deploy.md](deploy.md)); a restart alone does not re-mount secrets.

## Rotation

Rotate a secret when someone with access leaves, when it may have leaked, and otherwise once a year.

- **Database password.** `postgres_password` only seeds an empty data volume, so changing the file does nothing to a
  running database. Instead: `$C exec postgres psql -U wfk -d wfk -c "ALTER ROLE wfk PASSWORD '<new>'"` (run it
  interactively, not from a script that is logged), then write the new value into both `postgres_password` and
  `database_url_owner`, and recreate backup (migrate reads it on its next run). For `wfk_app` see
  [deploy.md](deploy.md) "Database roles".
- **`ip_hash_key`.** Used for the per-address limit, which lives in memory: rotating it only resets those counters.
- **`device_hash_key`.** Guest daily caps are counted per hashed device. After rotation every device counts as new for
  the rest of the day. Rotate after the evening peak.
- **Anthropic key.** Create the new key, write it, recreate web, check a model turn works (or that
  `model_failures` stays flat in the metrics), then revoke the old key.
- **Storage keys.** Create the new key pair for the bucket, write both files, recreate web, worker and backup, run
  `$C run --rm -e BACKUP_NOW=1 backup` to prove it, then delete the old pair.
- **Cloudflare token.** Create a new token with the same single permission, write it, recreate worker, watch for
  `cdn.purge` errors in `$C logs worker`, then delete the old token.

If a secret has leaked, revoke it at the provider first and rotate second.
