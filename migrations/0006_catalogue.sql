-- Up Migration
CREATE TABLE brand (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  url        text NOT NULL,
  platform   platform_type NOT NULL,
  terms      text NOT NULL DEFAULT '',              -- commercial terms summary (affiliate, referral, none)
  notes      text,
  synthetic  boolean NOT NULL DEFAULT false,        -- dummy test data; blocked in production (0007)
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE brand_authorisation (                  -- the scraper refuses any brand without a current row
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id           uuid NOT NULL REFERENCES brand(id) ON DELETE CASCADE,
  document_asset_id  uuid REFERENCES asset(id),
  scope_prefixes     text[] NOT NULL DEFAULT '{}',  -- URL prefixes covered
  granted_on         date NOT NULL,
  expires_on         date NOT NULL,
  recorded_by        uuid REFERENCES app_user(id),
  CHECK (expires_on > granted_on)
);
CREATE INDEX brand_authorisation_current ON brand_authorisation (brand_id, expires_on);

CREATE TABLE product (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id             uuid NOT NULL REFERENCES brand(id),
  source_url           text NOT NULL UNIQUE,
  name                 text NOT NULL,
  price_paise          integer NOT NULL CHECK (price_paise > 0),
  price_as_of          date NOT NULL,
  photo_asset_id       uuid REFERENCES asset(id),
  category_slug        text REFERENCES category(slug),        -- curator-set
  age_min_months       integer,                               -- curator-set, NEVER scraped (hard constraint 7)
  age_max_months       integer,
  material             text NOT NULL DEFAULT '',
  pieces               text NOT NULL DEFAULT '',
  availability_note    text NOT NULL DEFAULT '',
  cleaning             text NOT NULL DEFAULT '',
  short_description    text NOT NULL DEFAULT '',
  giftable             boolean NOT NULL DEFAULT false,
  curator_boost        smallint NOT NULL DEFAULT 0 CHECK (curator_boost BETWEEN 0 AND 10),
  personalisation_note text,                                  -- NULL = not personalisable. We never collect the name.
  sponsored_until      date,                                  -- buys position 2 only; never entry (hard constraint 5)
  status               product_status NOT NULL DEFAULT 'discovered',
  last_checked_at      timestamptz NOT NULL DEFAULT now(),
  suspended_reason     text,
  synthetic            boolean NOT NULL DEFAULT false,        -- dummy test data; blocked in production (0007)
  legacy_ref           text UNIQUE,                           -- demo id (p-*, syn-*); set only by the demo-data loader
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (age_min_months IS NULL OR age_max_months IS NULL OR age_max_months > age_min_months),
  CHECK (age_min_months IS NULL OR age_min_months >= 0),
  CHECK (status <> 'suspended' OR suspended_reason IS NOT NULL)
);

CREATE TABLE product_interest (
  product_id    uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  interest_slug text NOT NULL REFERENCES interest_tag(slug),
  PRIMARY KEY (product_id, interest_slug)
);
CREATE INDEX product_interest_by_tag ON product_interest (interest_slug, product_id);

CREATE TABLE product_occasion (
  product_id    uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  occasion_slug text NOT NULL REFERENCES occasion(slug),
  PRIMARY KEY (product_id, occasion_slug)
);

CREATE TABLE product_status_log (
  id             bigserial PRIMARY KEY,
  product_id     uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  from_status    product_status,
  to_status      product_status NOT NULL,
  actor_id       uuid REFERENCES app_user(id),
  at             timestamptz NOT NULL DEFAULT now(),
  skipped_reason text,                                  -- required when a stage is skipped (B3)
  reason         text                                   -- why a product was suspended (sweep or curator)
);
CREATE INDEX product_status_log_by_product ON product_status_log (product_id, at DESC);

-- Which age bands does a product overlap? (the parser's `age` slot is a band slug)
CREATE VIEW product_age_band AS
SELECT p.id AS product_id, b.slug AS band_slug
FROM product p
JOIN age_band b
  ON p.age_min_months <= b.max_months AND p.age_max_months >= b.min_months;

CREATE INDEX product_search_idx
  ON product (category_slug, age_min_months, age_max_months, price_paise)
  WHERE status = 'published';
CREATE INDEX product_status_idx ON product (status);
CREATE INDEX product_brand_idx ON product (brand_id);

-- Down Migration
DROP VIEW product_age_band;
DROP TABLE product_status_log;
DROP TABLE product_occasion;
DROP TABLE product_interest;
DROP TABLE product;
DROP TABLE brand_authorisation;
DROP TABLE brand;
