-- Up Migration
-- Synthetic (dummy) data is allowed in dev, CI and staging and is hard-blocked in production.
-- Fails closed: a database with no deployment_env row is treated as production, so nothing synthetic can be
-- written before `db:init` has named the environment.
-- Evidence, profiles, reasons, routes and interests all need a product row by foreign key, so blocking the product
-- blocks them. The host check catches synthetic rows that lost their flag (every synthetic brand host ends in
-- .example), for example a staging export re-imported into production.
CREATE FUNCTION reject_synthetic_in_production() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  test_host constant text := '^https?://[^/]*\.(example|test|invalid)(/|:|$)';
  bad boolean;
BEGIN
  IF COALESCE((SELECT env FROM deployment_env), 'production') <> 'production' THEN
    RETURN NEW;
  END IF;
  -- Separate branches: PL/pgSQL resolves every NEW.field in an expression, and brand has no legacy_ref.
  IF TG_TABLE_NAME = 'product' THEN
    bad := NEW.synthetic OR COALESCE(NEW.legacy_ref LIKE 'syn-%', false) OR NEW.source_url ~* test_host;
  ELSE
    bad := NEW.synthetic OR NEW.url ~* test_host;
  END IF;
  IF bad THEN
    RAISE EXCEPTION 'synthetic data is not allowed in production (% %)', TG_TABLE_NAME, NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER brand_no_synthetic   BEFORE INSERT OR UPDATE ON brand
  FOR EACH ROW EXECUTE FUNCTION reject_synthetic_in_production();
CREATE TRIGGER product_no_synthetic BEFORE INSERT OR UPDATE ON product
  FOR EACH ROW EXECUTE FUNCTION reject_synthetic_in_production();

-- Down Migration
DROP TRIGGER product_no_synthetic ON product;
DROP TRIGGER brand_no_synthetic ON brand;
DROP FUNCTION reject_synthetic_in_production();
