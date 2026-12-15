-- Up Migration
-- Claim lint, publish gate, visibility and the nightly sweep. SQL is the authority in production; the TypeScript
-- copy in packages/core/src/gate.ts serves the demo, and the parity and pattern tests keep the two equal.
-- Every rule that depends on the date has an _at(at) form; "today" is app_today(at). Wrappers call them with now().
-- Never edit this file once applied: a rule change is a new rules_v2 migration (plan section 4.4).

CREATE FUNCTION evidence_current_at(at timestamptz) RETURNS SETOF evidence
LANGUAGE sql STABLE AS $$
  SELECT * FROM evidence WHERE status = 'approved' AND (expires_on IS NULL OR expires_on >= app_today(at))
$$;

-- Which restricted claims does this product's page assert? age_suitability always; material when set;
-- safety_cert and developmental when any single text field matches the keyword list. The patterns are
-- SAFETY_PATTERN and DEVELOPMENTAL_PATTERN from packages/core/src/claims.ts after toPostgresPattern (\b -> \y);
-- a schema test fails if they drift. Each field is matched on its own, as in the demo, so a match cannot span two
-- fields; a point or play idea is its title and body (or prompt) joined by a space.
CREATE FUNCTION asserted_claims(pid uuid) RETURNS claim_type[]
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

-- Claims asserted but not backed by a current approved evidence row ("no record, no line").
CREATE FUNCTION missing_evidence_at(pid uuid, at timestamptz) RETURNS claim_type[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(c ORDER BY c), '{}')
  FROM unnest(asserted_claims(pid)) AS c
  WHERE NOT EXISTS (SELECT 1 FROM evidence_current_at(at) e WHERE e.product_id = pid AND e.claim_type = c)
$$;

CREATE FUNCTION publish_gate_at(pid uuid, at timestamptz)
RETURNS TABLE (key text, label text, ok boolean, detail text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  p         product%ROWTYPE;
  miss      claim_type[];
  n_reasons int;
  r         purchase_route%ROWTYPE;
BEGIN
  SELECT * INTO p FROM product WHERE id = pid;
  SELECT * INTO r FROM purchase_route WHERE product_id = pid AND status = 'active';
  SELECT count(*) INTO n_reasons FROM reason_line WHERE product_id = pid AND approved_at IS NOT NULL;
  miss := missing_evidence_at(pid, at);

  RETURN QUERY VALUES
    ('name',     'Name and brand set',                   coalesce(length(trim(p.name)) > 0 AND p.brand_id IS NOT NULL, false), coalesce(p.name, '(no product)')),
    ('photo',    'Photo set',                            p.photo_asset_id IS NOT NULL, coalesce(p.photo_asset_id::text, 'no photo')),
    ('age',      'Age band set',                         p.age_min_months IS NOT NULL AND p.age_max_months IS NOT NULL, coalesce(p.age_min_months::text, '?') || '-' || coalesce(p.age_max_months::text, '?') || ' months'),
    ('price',    'Price and as-of date set',             coalesce(p.price_paise > 0 AND p.price_as_of IS NOT NULL, false), coalesce(p.price_paise::text, '?') || ' paise as of ' || coalesce(p.price_as_of::text, '?')),
    ('url',      'Source URL set',                       coalesce(p.source_url ~ '^https?://', false), coalesce(p.source_url, '')),
    ('category', 'Category set',                         p.category_slug IS NOT NULL, coalesce(p.category_slug, 'none')),
    ('auth',     'Brand authorisation current',          EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at)), 'brand ' || coalesce(p.brand_id::text, '?')),
    ('profile',  'Editorial profile approved',           EXISTS (SELECT 1 FROM editorial_profile_current e WHERE e.product_id = pid), 'latest approved version'),
    ('reasons',  'At least 3 approved reason lines',     n_reasons >= 3, n_reasons::text || ' approved'),
    ('route',    'Active purchase route and disclosure', r.id IS NOT NULL AND length(r.disclosure_text) > 10, coalesce(r.kind::text, 'no route')),
    ('evidence', 'Evidence for every restricted claim',  cardinality(miss) = 0,
                 CASE WHEN cardinality(miss) = 0 THEN 'covered' ELSE 'missing or expired: ' || array_to_string(miss, ', ') END);
END $$;

-- What parents may see at an instant. Staleness counts whole IST calendar days (decision PD4), like the demo.
CREATE FUNCTION product_visible_at(at timestamptz) RETURNS SETOF product
LANGUAGE sql STABLE AS $$
  SELECT p.* FROM product p
  WHERE p.status = 'published'
    AND p.photo_asset_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at))
    AND app_today(at) - app_today(p.last_checked_at) <= 30
    AND EXISTS (SELECT 1 FROM purchase_route r WHERE r.product_id = p.id AND r.status = 'active')
    AND cardinality(missing_evidence_at(p.id, at)) = 0
$$;

-- Nightly sweep: production suspends with a reason (the demo only hides), so re-publishing passes the gate again.
-- The CDN purge rows come from the product_purge trigger.
CREATE FUNCTION sweep_catalogue_at(at timestamptz) RETURNS TABLE (suspended_id uuid, suspended_why text)
LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY
  WITH bad AS (
    SELECT p.id,
           CASE
             WHEN p.photo_asset_id IS NULL THEN 'No photo'
             WHEN NOT EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at)) THEN 'Brand authorisation missing or expired'
             WHEN app_today(at) - app_today(p.last_checked_at) > 30 THEN 'Stale: not refreshed for more than 30 days'
             WHEN NOT EXISTS (SELECT 1 FROM purchase_route r WHERE r.product_id = p.id AND r.status = 'active') THEN 'No active purchase route'
             ELSE 'Evidence missing or expired: ' || array_to_string(missing_evidence_at(p.id, at), ', ')
           END AS why
    FROM product p
    WHERE p.status = 'published'
      AND NOT EXISTS (SELECT 1 FROM product_visible_at(at) v WHERE v.id = p.id)
  ), upd AS (
    UPDATE product p SET status = 'suspended', suspended_reason = bad.why
    FROM bad WHERE p.id = bad.id
    RETURNING p.id, bad.why
  ), logged AS (
    INSERT INTO product_status_log (product_id, from_status, to_status, reason)
    SELECT upd.id, 'published', 'suspended', upd.why FROM upd
    RETURNING product_id
  )
  SELECT upd.id, upd.why FROM upd;
END $$;

-- Wrappers at the real time. Views freeze their column list: any migration that adds a column to evidence or
-- product recreates these two views (finding F15).
CREATE VIEW evidence_current AS SELECT * FROM evidence_current_at(now());
CREATE VIEW product_visible AS SELECT * FROM product_visible_at(now());
CREATE FUNCTION missing_evidence(pid uuid) RETURNS claim_type[] LANGUAGE sql STABLE AS $$ SELECT missing_evidence_at(pid, now()) $$;
CREATE FUNCTION publish_gate(pid uuid) RETURNS TABLE (key text, label text, ok boolean, detail text)
LANGUAGE sql STABLE AS $$ SELECT * FROM publish_gate_at(pid, now()) $$;
CREATE FUNCTION sweep_catalogue() RETURNS TABLE (suspended_id uuid, suspended_why text)
LANGUAGE sql AS $$ SELECT * FROM sweep_catalogue_at(now()) $$;

-- The gate cannot be skipped: any transition to 'published' runs it. AFTER, not BEFORE, so the gate reads the
-- row as written: an UPDATE that publishes and removes the photo in one statement is checked without the photo.
CREATE FUNCTION enforce_publish_gate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bad text;
BEGIN
  IF NEW.status = 'published' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'published') THEN
    SELECT string_agg(g.label, '; ') INTO bad FROM publish_gate_at(NEW.id, now()) g WHERE NOT g.ok;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'Publish gate failed: %', bad USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER product_publish_gate AFTER INSERT OR UPDATE OF status ON product
  FOR EACH ROW EXECUTE FUNCTION enforce_publish_gate();

-- Down Migration
DROP TRIGGER product_publish_gate ON product;
DROP FUNCTION enforce_publish_gate();
DROP FUNCTION sweep_catalogue();
DROP FUNCTION publish_gate(uuid);
DROP FUNCTION missing_evidence(uuid);
DROP VIEW product_visible;
DROP VIEW evidence_current;
DROP FUNCTION sweep_catalogue_at(timestamptz);
DROP FUNCTION product_visible_at(timestamptz);
DROP FUNCTION publish_gate_at(uuid, timestamptz);
DROP FUNCTION missing_evidence_at(uuid, timestamptz);
DROP FUNCTION asserted_claims(uuid);
DROP FUNCTION evidence_current_at(timestamptz);
