# Import dry run (local, fictional data)

Run on 2026-12-14 on a developer laptop against a throwaway local database, with the importer and worker exactly
as committed. Every output below is pasted unedited, except that the `[startup]` configuration line each command
prints is left out (and step 2, where it is shortened). All data is FICTIONAL (`examples/`).

**What this run used, and how staging differs.** The importer uploads the file to S3-compatible object storage and
the worker reads it back. The dev Compose file names the `minio/minio` and `minio/mc` images, but on 2026-12-14
neither Docker Hub (`pull access denied ... repository does not exist or may require 'docker login'`) nor quay.io
(`401 Unauthorized`) served them to this machine. This run therefore used a LocalStack 3.8.1 container (S3 only) as
the object store. Staging and production use the client's own S3-compatible bucket (`client-accounts-checklist.md`).

*Since M2-T14:* the dev Compose file runs SeaweedFS (`chrislusf/seaweedfs:4.57`) instead of MinIO, so a later run
needs no LocalStack: `docker compose --env-file backend/.env -f docker/compose.dev.yml --profile dev up` starts the
store with the `wfk-dev` bucket, and web and worker connect as `wfk_app`. This run has not been repeated that way.

## 0. Setup (developer)

    # a throwaway S3 endpoint and bucket
    docker run -d --name wfk-curation-s3 -p 127.0.0.1:4599:4566 -e SERVICES=s3 localstack/localstack:3.8.1
    docker exec wfk-curation-s3 awslocal s3 mb s3://wfk-dev

    # a throwaway database on the local dev Postgres, migrated, environment "dev"
    docker exec wfk-dev-postgres psql -U wfk -d wfk_dev -c "CREATE DATABASE wfk_curation_dryrun"
    DATABASE_URL=postgres://wfk:wfk-dev-only@127.0.0.1:5442/wfk_curation_dryrun npm -w backend run db:init -- --env dev

Output of the last command:

    [db]: up 20 migration(s): 0001_enums, 0002_vocabulary, 0003_vocabulary_seed, 0004_environment, 0005_users_assets_consent, 0006_catalogue, 0007_synthetic_guard, 0008_editorial_evidence, 0009_commercial, 0010_parent_data, 0011_sessions_events_spend, 0012_scraper, 0013_catalogue_state, 0014_rules_v1, 0015_import_run, 0016_metrics, 0017_rules_v2, 0018_metrics_v2, 0019_consent_withdrawal, 0020_drop_app_user_name
    [db]: environment is dev

The importer and worker read these settings (dev-only values; never use them anywhere else):

    export WFK_ENV=dev
    export DATABASE_URL=postgres://wfk:wfk-dev-only@127.0.0.1:5442/wfk_curation_dryrun
    export S3_ENDPOINT=http://127.0.0.1:4599 S3_BUCKET=wfk-dev S3_ACCESS_KEY=test S3_SECRET_KEY=test

## 1. Add the brand with `brands.sql`

    psql "postgres://wfk@127.0.0.1:5442/wfk_curation_dryrun" -v ON_ERROR_STOP=1 -f docs/curation/brands.sql

Output:

    BEGIN
    DO
                 new_brand_id             | granted_on | expires_on
    --------------------------------------+------------+------------
     88bca2d1-6ae1-46e0-8866-89bfcf59d428 | 2026-12-01 | 2027-11-30
    (1 row)

    INSERT 0 1
    COMMIT

Running it a second time is refused, and nothing changes (exit code 3; still 1 brand and 1 authorisation):

    BEGIN
    psql:brands.sql:34: ERROR:  a brand with this site already exists
    CONTEXT:  PL/pgSQL function inline_code_block line 3 at RAISE

## 2. Start the worker (its own terminal)

    npm -w backend run worker

Output (the configuration line is shortened here; it prints only "set", "[redacted]" or non-secret values):

    [startup]: ready {"app":"wfk-worker","env":"dev", ...}
    [worker]: started {}

## 3. Import the clean sample

    npm -w backend run csv:import -- --file docs/curation/examples/sample-products.csv --by curator@example.com

Output:

    [import]: queued run f933327d-b8b9-4ccd-81cc-ac2b4afff902; waiting for the worker
    [import]: done, 10 rows applied

(Recorded with M1. Since M2-T02 the last line reads `[import]: done, created 10, updated 0, unchanged 0`, and the
sample file has an `occasions` column; this run has not been repeated with the new wording.)

The 10 products are in the `discovered` stage and parents see none of them (`product_visible` has 0 rows). The
publish checks for one of them show what the CSV covers and what waits for M2:

    psql ... -c "select g.* from product p, publish_gate(p.id) g where p.name = 'FICTIONAL Stack Tower'"

       key    |                label                 | ok |                    detail
    ----------+--------------------------------------+----+-----------------------------------------------
     name     | Name and brand set                   | t  | FICTIONAL Stack Tower
     photo    | Photo set                            | f  | no photo
     age      | Age band set                         | t  | 24-72 months
     price    | Price and as-of date set             | t  | 89900 paise as of 2026-12-10
     url      | Source URL set                       | t  | https://toyworks.example/products/stack-tower
     category | Category set                         | t  | building
     auth     | Brand authorisation current          | t  | brand 88bca2d1-6ae1-46e0-8866-89bfcf59d428
     profile  | Editorial profile approved           | f  | latest approved version
     reasons  | At least 3 approved reason lines     | f  | 0 approved
     route    | Active purchase route and disclosure | f  | no route
     evidence | Evidence for every restricted claim  | f  | missing or expired: age_suitability
    (11 rows)

## 4. Import the broken copy

`examples/sample-products-broken.csv` is the clean file with one mistake in each of lines 3 to 11 (line 2 is
unchanged). It was imported **after** the clean file, so every row whose address is already in the catalogue also
reports `duplicate_url`: a blank `id` always means "new product".

    npm -w backend run csv:import -- --file docs/curation/examples/sample-products-broken.csv --by curator@example.com

Output (exit code 1):

    [import]: queued run f9c43259-b6b1-4eca-9a98-f4d666618b74; waiting for the worker
    [import]: failed, nothing was written. 18 error(s):
    [import]:   line 2 source_url: duplicate_url (another product already has this address)
    [import]:   line 3 source_url: duplicate_url (another product already has this address)
    [import]:   line 3 price_inr: bad_price (must be a number above 0 with at most 2 decimals)
    [import]:   line 4 source_url: duplicate_url (another product already has this address)
    [import]:   line 4 category: unknown_category (not a category slug)
    [import]:   line 5 source_url: duplicate_url (another product already has this address)
    [import]:   line 5 age_min_months: bad_age (whole months, 0 <= min < max <= 180, or both blank)
    [import]:   line 6 source_url: duplicate_url (another product already has this address)
    [import]:   line 6 interests: unknown_interest (not an interest slug)
    [import]:   line 7 source_url: host_mismatch (the address is not on the brand's site)
    [import]:   line 8 source_url: duplicate_url (another product already has this address)
    [import]:   line 8 price_as_of: bad_date (must be a date as YYYY-MM-DD, not in the future)
    [import]:   line 9 brand: unknown_brand (no brand has this id or name)
    [import]:   line 9 source_url: duplicate_url (another product already has this address)
    [import]:   line 10 source_url: duplicate_url (another product already has this address)
    [import]:   line 10 giftable: bad_boolean (must be true, false or blank)
    [import]:   line 11 source_url: duplicate_url (another product already has this address)
    [import]:   line 11 curator_boost: bad_boost (must be a whole number from 0 to 10)

The mistakes, by line: 3 `price_inr` is "about 2500"; 4 `category` is "crafts"; 5 ages are 96 to 36; 6 interests
include "cooking"; 7 the address is on another shop's site; 8 the date is "10/12/2026"; 9 the brand does not exist;
10 `giftable` is "yes"; 11 `curator_boost` is 25. Messages never repeat the cell's value.

Nothing was written: the catalogue still has exactly the 10 products from step 3, and the run is stored as `failed`
with its 18 errors (codes, lines and columns only).

## 5. Export, then import the export unchanged

    npm -w backend run csv:export -- --out <scratch folder>/export.csv
    npm -w backend run csv:import -- --file <scratch folder>/export.csv --by curator@example.com

Output:

    [csv-export]: wrote 10 products
    [import]: queued run b955a50c-6aec-40b4-a22c-8d1966f916d3; waiting for the worker
    [import]: done, 10 rows applied

The exported rows carry each product's `id` and the brand's id, and end with the read-only `status` column. "10
rows applied" counts the rows accepted; an unchanged export changes nothing (still 10 products, 10 addresses). The
test `backend/test/csv/import.spec.ts` "round trip: export, import, export gives the same bytes and changes nothing"
proves that.

The three runs as stored:

       kind   | status | rows_ok | errors | created_by
    ----------+--------+---------+--------+------------
     products | done   |      10 |      0 |
     products | failed |       0 |     18 |
     products | done   |      10 |      0 |

`created_by` is empty because `curator@example.com` has no staff account; the email is still kept in the audit log.

## 6. Clean up

    docker exec wfk-dev-postgres psql -U wfk -d wfk_dev -c "DROP DATABASE wfk_curation_dryrun"
    docker rm -f wfk-curation-s3

Stop the worker with Ctrl-C.
