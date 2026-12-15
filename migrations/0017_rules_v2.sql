-- Up Migration
-- rules_v2 (plan 4.6 step 4): the snapshot at 5,000 products took 522 ms against a 500 ms budget, almost all of it
-- running the claim regexes once per product inside product_visible_at. The claims a product asserts now live in
-- product.asserted_claims, kept current by triggers, and the date rules read that column. The regexes run only when
-- a product's text or its editorial profile changes. Same answers as rules_v1 (the parity and schema tests check it).

-- The keyword patterns, once. SAFETY_PATTERN and DEVELOPMENTAL_PATTERN from packages/core/src/claims.ts after
-- toPostgresPattern (\b -> \y); a schema test fails if they drift. Each text is matched on its own.
CREATE FUNCTION claims_in_texts(material text, texts text[]) RETURNS claim_type[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['age_suitability']::claim_type[]
    || CASE WHEN coalesce(material, '') <> '' THEN ARRAY['material']::claim_type[] ELSE '{}' END
    || CASE WHEN EXISTS (SELECT 1 FROM unnest(texts) t
                         WHERE t ~* '\y(isi|bis|certified|certification|non-?toxic|bpa[- ]?free|safety[- ]tested|lead[- ]free|child[- ]safe)\y')
            THEN ARRAY['safety_cert']::claim_type[] ELSE '{}' END
    || CASE WHEN EXISTS (SELECT 1 FROM unnest(texts) t
                         WHERE t ~* '\y(develops?|improves?|boosts?|enhances?|builds? (fine|gross)|helps (your )?(child|kids?) (to )?(learn|develop))\y')
            THEN ARRAY['developmental']::claim_type[] ELSE '{}' END
$$;

-- The texts of a product page that can assert a claim: the short description and the latest approved profile.
-- A point or play idea is its title and body (or prompt) joined by a space, as in the demo.
CREATE FUNCTION page_texts(pid uuid, short_description text) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT ARRAY[short_description] || coalesce((
    SELECT ARRAY[e.intro, e.why_picked]
      || ARRAY(SELECT coalesce(x->>'title', '') || ' ' || coalesce(x->>'body', '')   FROM jsonb_array_elements(e.points) x)
      || ARRAY(SELECT coalesce(x->>'title', '') || ' ' || coalesce(x->>'prompt', '') FROM jsonb_array_elements(e.play_ideas) x)
    FROM editorial_profile_current e WHERE e.product_id = pid), '{}')
$$;

-- Computed from the current rows (the authority the stored column must always equal).
CREATE OR REPLACE FUNCTION asserted_claims(pid uuid) RETURNS claim_type[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT claims_in_texts(p.material, page_texts(p.id, p.short_description)) FROM product p WHERE p.id = pid), '{}')
$$;

ALTER TABLE product ADD COLUMN asserted_claims claim_type[] NOT NULL DEFAULT ARRAY['age_suitability']::claim_type[];

CREATE FUNCTION product_set_asserted_claims() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.asserted_claims := claims_in_texts(NEW.material, page_texts(NEW.id, NEW.short_description));
  RETURN NEW;
END $$;
CREATE TRIGGER product_asserted_claims BEFORE INSERT OR UPDATE ON product
  FOR EACH ROW EXECUTE FUNCTION product_set_asserted_claims();

-- A profile change can change what the page asserts: recompute the product's column (the BEFORE trigger above does
-- the work), only when the claims really change, so an ordinary profile edit writes no product row. A deleted
-- product has nothing to recompute.
-- The check comes first because an UPDATE that matches no row still fires product's statement triggers (a version
-- bump).
CREATE FUNCTION profile_refresh_asserted_claims() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ids uuid[] := ARRAY[CASE WHEN TG_OP <> 'INSERT' THEN OLD.product_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.product_id END];
BEGIN
  IF EXISTS (SELECT 1 FROM product p WHERE p.id = ANY(ids)
             AND p.asserted_claims IS DISTINCT FROM claims_in_texts(p.material, page_texts(p.id, p.short_description))) THEN
    UPDATE product p SET asserted_claims = p.asserted_claims WHERE p.id = ANY(ids);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER editorial_profile_asserted_claims AFTER INSERT OR UPDATE OR DELETE ON editorial_profile
  FOR EACH ROW EXECUTE FUNCTION profile_refresh_asserted_claims();

-- The column is derived, so a change to it alone does not purge a product page (the change that caused it does).
CREATE OR REPLACE FUNCTION enqueue_product_purge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'published' THEN INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (OLD.id, 'product'); END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status = 'published' THEN INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.id, 'product'); END IF;
  ELSIF (OLD.status = 'published' OR NEW.status = 'published')
        AND (to_jsonb(OLD) - 'last_checked_at' - 'asserted_claims') IS DISTINCT FROM (to_jsonb(NEW) - 'last_checked_at' - 'asserted_claims') THEN
    INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.id, 'product');
  END IF;
  RETURN NULL;
END $$;

-- Fill the column for existing rows (fires the BEFORE trigger).
UPDATE product SET asserted_claims = asserted_claims;

-- Claims the product asserts that no current approved evidence covers.
CREATE OR REPLACE FUNCTION missing_evidence_at(pid uuid, at timestamptz) RETURNS claim_type[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(c ORDER BY c), '{}')
  FROM product p, unnest(p.asserted_claims) AS c
  WHERE p.id = pid
    AND NOT EXISTS (SELECT 1 FROM evidence_current_at(at) e WHERE e.product_id = pid AND e.claim_type = c)
$$;

-- Same predicates as rules_v1; the evidence check reads the stored claims inline, so it stays a plain join.
CREATE OR REPLACE FUNCTION product_visible_at(at timestamptz) RETURNS SETOF product
LANGUAGE sql STABLE AS $$
  SELECT p.* FROM product p
  WHERE p.status = 'published'
    AND p.photo_asset_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at))
    AND app_today(at) - app_today(p.last_checked_at) <= 30
    AND EXISTS (SELECT 1 FROM purchase_route r WHERE r.product_id = p.id AND r.status = 'active')
    AND NOT EXISTS (
      SELECT 1 FROM unnest(p.asserted_claims) AS c
      WHERE NOT EXISTS (SELECT 1 FROM evidence e
                        WHERE e.product_id = p.id AND e.claim_type = c AND e.status = 'approved'
                          AND (e.expires_on IS NULL OR e.expires_on >= app_today(at))))
$$;

-- product_visible froze product's column list when it was created; recreate it with the new column (finding F15).
DROP VIEW product_visible;
CREATE VIEW product_visible AS SELECT * FROM product_visible_at(now());

-- Down Migration
DROP VIEW product_visible;

CREATE OR REPLACE FUNCTION product_visible_at(at timestamptz) RETURNS SETOF product
LANGUAGE sql STABLE AS $$
  SELECT p.* FROM product p
  WHERE p.status = 'published'
    AND p.photo_asset_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at))
    AND app_today(at) - app_today(p.last_checked_at) <= 30
    AND EXISTS (SELECT 1 FROM purchase_route r WHERE r.product_id = p.id AND r.status = 'active')
    AND cardinality(missing_evidence_at(p.id, at)) = 0
$$;

CREATE OR REPLACE FUNCTION missing_evidence_at(pid uuid, at timestamptz) RETURNS claim_type[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(c ORDER BY c), '{}')
  FROM unnest(asserted_claims(pid)) AS c
  WHERE NOT EXISTS (SELECT 1 FROM evidence_current_at(at) e WHERE e.product_id = pid AND e.claim_type = c)
$$;

CREATE OR REPLACE FUNCTION enqueue_product_purge() RETURNS trigger LANGUAGE plpgsql AS $$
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

DROP TRIGGER editorial_profile_asserted_claims ON editorial_profile;
DROP FUNCTION profile_refresh_asserted_claims();
DROP TRIGGER product_asserted_claims ON product;
DROP FUNCTION product_set_asserted_claims();
ALTER TABLE product DROP COLUMN asserted_claims;

CREATE OR REPLACE FUNCTION asserted_claims(pid uuid) RETURNS claim_type[]
LANGUAGE plpgsql STABLE AS $$
DECLARE
  p     product%ROWTYPE;
  prof  editorial_profile_current%ROWTYPE;
  texts text[];
  out   claim_type[] := ARRAY['age_suitability']::claim_type[];
BEGIN
  SELECT * INTO p FROM product WHERE id = pid;
  IF NOT FOUND THEN RETURN '{}'; END IF;
  IF p.material <> '' THEN out := out || 'material'::claim_type; END IF;
  texts := ARRAY[p.short_description];
  SELECT * INTO prof FROM editorial_profile_current WHERE product_id = pid;
  IF FOUND THEN
    texts := texts || ARRAY[prof.intro, prof.why_picked]
      || ARRAY(SELECT coalesce(x->>'title', '') || ' ' || coalesce(x->>'body', '')   FROM jsonb_array_elements(prof.points) x)
      || ARRAY(SELECT coalesce(x->>'title', '') || ' ' || coalesce(x->>'prompt', '') FROM jsonb_array_elements(prof.play_ideas) x);
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(texts) t
             WHERE t ~* '\y(isi|bis|certified|certification|non-?toxic|bpa[- ]?free|safety[- ]tested|lead[- ]free|child[- ]safe)\y') THEN
    out := out || 'safety_cert'::claim_type;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(texts) t
             WHERE t ~* '\y(develops?|improves?|boosts?|enhances?|builds? (fine|gross)|helps (your )?(child|kids?) (to )?(learn|develop))\y') THEN
    out := out || 'developmental'::claim_type;
  END IF;
  RETURN out;
END $$;

DROP FUNCTION page_texts(uuid, text);
DROP FUNCTION claims_in_texts(text, text[]);

CREATE VIEW product_visible AS SELECT * FROM product_visible_at(now());
