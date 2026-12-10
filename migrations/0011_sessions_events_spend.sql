-- Up Migration
-- Counts only, never text (hard constraint 1). Session, chat and device-day rows are deleted after 30 days by the
-- retention job, after their counts are rolled up into metrics_daily_rollup (0016).
CREATE TABLE session (                                  -- used only for caps
  id          text PRIMARY KEY,                          -- random cookie value
  started_at  timestamptz NOT NULL DEFAULT now(),
  turn_count  integer NOT NULL DEFAULT 0,
  ip_hash     text,                                      -- salted, salt rotates daily
  device_hash text
);
CREATE INDEX session_started ON session (started_at);

CREATE TABLE chat (                                     -- one conversation
  id          text PRIMARY KEY,                          -- random per chat
  session_id  text REFERENCES session(id) ON DELETE SET NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  turn_count  integer NOT NULL DEFAULT 0,                -- all turns
  typed_count integer NOT NULL DEFAULT 0,                -- typed messages (guest/user chat caps)
  tap_count   integer NOT NULL DEFAULT 0                 -- pill taps (pill-tap cap)
);
CREATE INDEX chat_started ON chat (started_at);

CREATE TABLE guest_device_day (                          -- guest typed messages per device per IST day, across chats
  device_hash text NOT NULL,
  day         date NOT NULL,
  typed_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (device_hash, day)
);

CREATE TABLE redirect_event (                           -- the revenue event
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at                timestamptz NOT NULL DEFAULT now(),
  product_id        uuid NOT NULL REFERENCES product(id),
  purchase_route_id uuid NOT NULL REFERENCES purchase_route(id),
  position          smallint,                            -- rank position of the card clicked
  session_id        text REFERENCES session(id) ON DELETE SET NULL,
  chat_id           text REFERENCES chat(id) ON DELETE SET NULL,   -- NULL for wishlist clicks
  source            text NOT NULL DEFAULT 'chat' CHECK (source IN ('chat','wishlist')),
  sponsored         boolean NOT NULL DEFAULT false,
  slots             jsonb NOT NULL CHECK (slots_are_coded(slots))
);
CREATE INDEX redirect_by_day ON redirect_event (at);
CREATE INDEX redirect_by_chat ON redirect_event (chat_id);
CREATE INDEX redirect_by_product ON redirect_event (product_id);

CREATE TABLE product_impression_day (                   -- how often each product is shown on a chat card
  day        date NOT NULL,
  product_id uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  shown      integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, product_id)
);

CREATE TABLE brand_sales_report (                       -- sales reported back by brands; we do not track purchases
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brand(id),
  product_id   uuid NOT NULL REFERENCES product(id),
  order_ref    text NOT NULL,
  sold_on      date NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  imported_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, order_ref)
);
CREATE INDEX sales_by_product ON brand_sales_report (product_id);

CREATE TABLE llm_usage (                                -- drives the daily kill switch
  day            date PRIMARY KEY,
  calls          integer NOT NULL DEFAULT 0,
  tokens_in      bigint  NOT NULL DEFAULT 0,
  tokens_out     bigint  NOT NULL DEFAULT 0,
  cost_paise     bigint  NOT NULL DEFAULT 0
);

CREATE TABLE spend_alert (                              -- raised once per period at 50/80/100%; 100% turns the model off
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope       text NOT NULL CHECK (scope IN ('day','month')),
  period      text NOT NULL,                             -- 'YYYY-MM-DD' or 'YYYY-MM'
  pct         smallint NOT NULL CHECK (pct IN (50, 80, 100)),
  spent_paise bigint NOT NULL,
  cap_paise   bigint NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope, period, pct)
);

-- Admin-tunable limits. sponsored_on defaults to false in production (decision Q4): it is turned on only after
-- a priced change. usd_inr_rate is the value hard-coded in the demo's parser today (finding F27).
CREATE TABLE ops_setting (
  singleton            boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  limit_specific       smallint NOT NULL DEFAULT 3 CHECK (limit_specific BETWEEN 1 AND 12),
  limit_vague          smallint NOT NULL DEFAULT 6 CHECK (limit_vague BETWEEN 1 AND 12),
  guest_chat_cap       smallint NOT NULL DEFAULT 5,
  user_chat_cap        smallint NOT NULL DEFAULT 10,
  guest_daily_cap      smallint NOT NULL DEFAULT 15,
  pill_tap_cap         smallint NOT NULL DEFAULT 40,
  llm_daily_cap_paise  bigint NOT NULL DEFAULT 2500,
  llm_monthly_paise    bigint NOT NULL DEFAULT 50000,
  llm_disabled         boolean NOT NULL DEFAULT false,
  usd_inr_rate         numeric(8,2) NOT NULL DEFAULT 95 CHECK (usd_inr_rate > 0),
  sponsored_on         boolean NOT NULL DEFAULT false,
  exposure_warn_pct    smallint NOT NULL DEFAULT 50,
  min_per_cell         smallint NOT NULL DEFAULT 3
);
INSERT INTO ops_setting DEFAULT VALUES;

-- Down Migration
DROP TABLE ops_setting;
DROP TABLE spend_alert;
DROP TABLE llm_usage;
DROP TABLE brand_sales_report;
DROP TABLE product_impression_day;
DROP TABLE redirect_event;
DROP TABLE guest_device_day;
DROP TABLE chat;
DROP TABLE session;
