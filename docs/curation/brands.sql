-- Adds ONE brand and its scraping/listing authorisation. Until M2 ships the brand screen, only a developer runs
-- this, by hand, with psql; the CSV importer cannot create brands (its `brand` column must name one that exists).
--
-- 1. Copy this file and change only the five \set lines below (the values shipped here are FICTIONAL).
-- 2. Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f brands-<name>.sql
-- 3. Keep the signed authorisation letter: M2 uploads it and links it (document_asset_id stays empty until then).
--
-- brand_url        the brand's own site, https://host. Every product's source_url must be on this host or a
--                  subdomain of it, or the importer rejects the row (host_mismatch).
-- platform         shopify | schema_org | csv | custom  (how the brand's pages are read)
-- granted_on       the date on the signed letter (YYYY-MM-DD)
-- expires_on       when it lapses; after this date every product of the brand stops showing to parents
-- scope_prefix     the URL prefix the letter covers, for example https://host/products/
--
-- The transaction refuses a second brand with the same site, and prints the new brand id at the end.

\set brand_name   'Toyworks Example (FICTIONAL)'
\set brand_url    'https://toyworks.example'
\set platform     'shopify'
\set granted_on   '2026-12-01'
\set expires_on   '2027-11-30'
\set scope_prefix 'https://toyworks.example/products/'

\set ON_ERROR_STOP on
BEGIN;

-- psql variables are not visible inside DO; pass the site through a setting local to this transaction.
SELECT set_config('wfk.brand_url', :'brand_url', true) \gset

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM brand WHERE lower(rtrim(url, '/')) = lower(rtrim(current_setting('wfk.brand_url'), '/'))) THEN
    RAISE EXCEPTION 'a brand with this site already exists';
  END IF;
END $$ LANGUAGE plpgsql;

WITH b AS (
  INSERT INTO brand (name, url, platform)
  VALUES (:'brand_name', :'brand_url', :'platform'::platform_type)
  RETURNING id
)
INSERT INTO brand_authorisation (brand_id, scope_prefixes, granted_on, expires_on)
SELECT b.id, ARRAY[:'scope_prefix'], :'granted_on'::date, :'expires_on'::date FROM b
RETURNING brand_id AS new_brand_id, granted_on, expires_on;

COMMIT;
