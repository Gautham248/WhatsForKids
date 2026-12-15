-- Up Migration
-- Sponsored placement lives on product.sponsored_until; the reserved purchase_route.sponsored column from
-- schema.sql is not created (finding F9).
CREATE TABLE purchase_route (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  url             text NOT NULL CHECK (url ~ '^https?://'),   -- built server-side; /out never takes a URL from the client
  kind            route_kind NOT NULL,
  disclosure_text text NOT NULL,                               -- 'none' routes say so honestly
  terms           jsonb NOT NULL DEFAULT '{}',
  status          route_status NOT NULL DEFAULT 'active'
);
CREATE UNIQUE INDEX one_active_route_per_product ON purchase_route (product_id) WHERE status = 'active';

-- Down Migration
DROP TABLE purchase_route;
