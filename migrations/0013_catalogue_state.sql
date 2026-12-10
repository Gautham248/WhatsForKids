-- Up Migration
CREATE TABLE audit_log (
  id        bigserial PRIMARY KEY,
  actor_id  uuid REFERENCES app_user(id),
  action    text NOT NULL,
  entity    text NOT NULL,
  entity_id text,
  before    jsonb,
  after     jsonb,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_by_entity ON audit_log (entity, entity_id, at DESC);

-- Catalogue version: part of every search cache key. Bumped by any change that can alter what a parent sees
-- (finding F7 adds brand, authorisation, profile, interests, occasions, assets and ops settings to the list).
CREATE TABLE catalogue_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version   bigint NOT NULL DEFAULT 1
);
INSERT INTO catalogue_state DEFAULT VALUES;

CREATE FUNCTION bump_catalogue_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE catalogue_state SET version = version + 1;
  RETURN NULL;
END $$;

CREATE TRIGGER product_bump             AFTER INSERT OR UPDATE OR DELETE ON product             FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER evidence_bump            AFTER INSERT OR UPDATE OR DELETE ON evidence            FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER route_bump               AFTER INSERT OR UPDATE OR DELETE ON purchase_route      FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER reason_bump              AFTER INSERT OR UPDATE OR DELETE ON reason_line         FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER brand_bump               AFTER INSERT OR UPDATE OR DELETE ON brand               FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER brand_authorisation_bump AFTER INSERT OR UPDATE OR DELETE ON brand_authorisation FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER editorial_profile_bump   AFTER INSERT OR UPDATE OR DELETE ON editorial_profile   FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER product_interest_bump    AFTER INSERT OR UPDATE OR DELETE ON product_interest    FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER product_occasion_bump    AFTER INSERT OR UPDATE OR DELETE ON product_occasion    FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER asset_bump               AFTER INSERT OR UPDATE OR DELETE ON asset               FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();
CREATE TRIGGER ops_setting_bump         AFTER INSERT OR UPDATE OR DELETE ON ops_setting         FOR EACH STATEMENT EXECUTE FUNCTION bump_catalogue_version();

-- CDN purge outbox. Written in the same transaction as the change; the worker's cdn.purge job drains it and
-- deletes a row only after Cloudflare accepted the purge. product_id has no foreign key: the product may be gone.
CREATE TABLE cdn_purge_outbox (
  id         bigserial PRIMARY KEY,
  product_id uuid NOT NULL,
  reason     text NOT NULL CHECK (reason IN ('product', 'evidence', 'route', 'profile', 'reasons')),
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cdn_purge_outbox_at ON cdn_purge_outbox (at);

-- A product page can change only if the product is, or was, published. last_checked_at alone does not change it.
CREATE FUNCTION enqueue_product_purge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'published' THEN INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (OLD.id, 'product'); END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status = 'published' THEN INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.id, 'product'); END IF;
  ELSIF (OLD.status = 'published' OR NEW.status = 'published')
        AND (to_jsonb(OLD) - 'last_checked_at') IS DISTINCT FROM (to_jsonb(NEW) - 'last_checked_at') THEN
    INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.id, 'product');
  END IF;
  RETURN NULL;
END $$;

-- Rows that belong to a product (evidence, routes, profiles, reason lines): purge that product's page.
CREATE FUNCTION enqueue_child_purge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (OLD.product_id, TG_ARGV[0]);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.product_id, TG_ARGV[0]);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER product_purge           AFTER INSERT OR UPDATE OR DELETE ON product           FOR EACH ROW EXECUTE FUNCTION enqueue_product_purge();
CREATE TRIGGER evidence_purge          AFTER INSERT OR UPDATE OR DELETE ON evidence          FOR EACH ROW EXECUTE FUNCTION enqueue_child_purge('evidence');
CREATE TRIGGER route_purge             AFTER INSERT OR UPDATE OR DELETE ON purchase_route    FOR EACH ROW EXECUTE FUNCTION enqueue_child_purge('route');
CREATE TRIGGER editorial_profile_purge AFTER INSERT OR UPDATE OR DELETE ON editorial_profile FOR EACH ROW EXECUTE FUNCTION enqueue_child_purge('profile');
CREATE TRIGGER reason_line_purge       AFTER INSERT OR UPDATE OR DELETE ON reason_line       FOR EACH ROW EXECUTE FUNCTION enqueue_child_purge('reasons');

-- Down Migration
DROP TRIGGER reason_line_purge ON reason_line;
DROP TRIGGER editorial_profile_purge ON editorial_profile;
DROP TRIGGER route_purge ON purchase_route;
DROP TRIGGER evidence_purge ON evidence;
DROP TRIGGER product_purge ON product;
DROP FUNCTION enqueue_child_purge();
DROP FUNCTION enqueue_product_purge();
DROP TABLE cdn_purge_outbox;
DROP TRIGGER ops_setting_bump ON ops_setting;
DROP TRIGGER asset_bump ON asset;
DROP TRIGGER product_occasion_bump ON product_occasion;
DROP TRIGGER product_interest_bump ON product_interest;
DROP TRIGGER editorial_profile_bump ON editorial_profile;
DROP TRIGGER brand_authorisation_bump ON brand_authorisation;
DROP TRIGGER brand_bump ON brand;
DROP TRIGGER reason_bump ON reason_line;
DROP TRIGGER route_bump ON purchase_route;
DROP TRIGGER evidence_bump ON evidence;
DROP TRIGGER product_bump ON product;
DROP FUNCTION bump_catalogue_version();
DROP TABLE catalogue_state;
DROP TABLE audit_log;
