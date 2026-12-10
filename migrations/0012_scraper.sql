-- Up Migration
-- Raw is kept apart from curated. scrape_snapshot is immutable raw extraction that nothing in the parent lane
-- reads. The scraper only proposes factual fields; scrape_diff is how a change reaches `product` (hard constraint 7).
CREATE TABLE scrape_site (
  brand_id          uuid PRIMARY KEY REFERENCES brand(id) ON DELETE CASCADE,
  adapter           platform_type NOT NULL,
  fetch_limits      jsonb NOT NULL DEFAULT '{"rps":1,"timeout_s":10,"max_bytes":2000000}',
  refresh_interval  interval NOT NULL DEFAULT '7 days',
  enabled           boolean NOT NULL DEFAULT true
);

CREATE TABLE scrape_fixture (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id        uuid NOT NULL REFERENCES brand(id) ON DELETE CASCADE,
  path            text NOT NULL,
  captured_on     date NOT NULL,
  required_fields text[] NOT NULL DEFAULT '{name,price,currency,image}',
  expected_json   jsonb NOT NULL,
  UNIQUE (brand_id, path, captured_on)
);

CREATE TABLE scrape_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid REFERENCES brand(id) ON DELETE SET NULL,
  product_id   uuid REFERENCES product(id) ON DELETE SET NULL,
  kind         text NOT NULL CHECK (kind IN ('refresh', 'single', 'csv')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL DEFAULT 'running',
  fields_found text[],
  error        text                                      -- a code and a message written by our code, never scraped text
);

CREATE TABLE scrape_snapshot (                          -- immutable
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   uuid REFERENCES product(id) ON DELETE CASCADE,
  source_url   text NOT NULL,
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  parsed       jsonb NOT NULL,
  content_hash text NOT NULL
);
CREATE INDEX snapshot_by_product ON scrape_snapshot (product_id, fetched_at DESC);

CREATE TABLE scrape_diff (                              -- approval queue; the old approved value stays live meanwhile
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id  uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  field       diff_field NOT NULL,
  old_value   text NOT NULL,
  new_value   text NOT NULL,
  status      diff_status NOT NULL DEFAULT 'pending',
  decided_by  uuid REFERENCES app_user(id),
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX diff_pending ON scrape_diff (status) WHERE status = 'pending';

-- Down Migration
DROP TABLE scrape_diff;
DROP TABLE scrape_snapshot;
DROP TABLE scrape_run;
DROP TABLE scrape_fixture;
DROP TABLE scrape_site;
