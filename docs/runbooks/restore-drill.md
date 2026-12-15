# Restore drill runbook

Proves the nightly backups can be restored. Run it monthly and before go-live. It is done for go-live when someone
other than its author has run it once from this page alone (plan 10.5), and the result is in
[restore-log.md](restore-log.md).

The drill never touches the live database: it restores into a throwaway Postgres container on a private Docker network,
checks it, and removes it.

## Steps

1. On the server, in the folder that holds `docker/` and `scripts/` from the repository, load the environment's
   settings:

   ```sh
   set -a; . /etc/wfk/<env>.env; set +a
   ```

2. Run the drill:

   ```sh
   scripts/restore-drill.sh
   ```

   It downloads the newest `backups/wfk-<timestamp>.dump` using the backup image and the storage keys in
   `/etc/wfk/secrets`, restores it, and checks:

   - every migration file in the release is recorded as applied, and no other;
   - the catalogue tables (`product`, `brand`, `evidence`, `purchase_route`, `reason_line`) and the settings tables
     have rows;
   - `catalogue_state` and `deployment_env` read back.

3. It ends with `pass` or `FAIL: <what failed>` and prints one table row. Fill in your name and add the row to
   [restore-log.md](restore-log.md).

To try the drill on a dump file you already have (for example on a workstation): `scripts/restore-drill.sh --dump
<file>`.

## If it fails

- `no dump found under backups/`: the nightly backup is not running. Check `$C logs backup` and the heartbeat service.
- `pg_restore`: the dump is damaged or was made by a newer Postgres. Try the previous night's dump (download it with
  the AWS CLI in the backup image) and report it.
- `migrations`: the dump is older than the last deploy, or from another environment. Check the dump's age in the row.
- `rows in <table>`: the database was empty when the dump was made. Treat it as an incident.

In every case the live site is unaffected.
