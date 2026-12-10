-- Up Migration
-- Which environment this database belongs to. Set once by `npm -w backend run db:init -- --env <name>`.
-- The row can never be changed, and once it says 'production' it can never be removed. Unlike a session setting,
-- no SQL session can override it. The synthetic-data guard (0007) and the app's startup check both read it.
CREATE TABLE deployment_env (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  env       text NOT NULL CHECK (env IN ('dev', 'ci', 'staging', 'production')),
  set_at    timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION deployment_env_is_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'deployment_env cannot be changed (it is %)', OLD.env USING ERRCODE = 'P0001';
  END IF;
  -- DELETE (row trigger) or TRUNCATE (statement trigger: OLD is not available, so read the table).
  IF EXISTS (SELECT 1 FROM deployment_env WHERE env = 'production') THEN
    RAISE EXCEPTION 'deployment_env cannot be removed from a production database' USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE WHEN TG_LEVEL = 'ROW' THEN OLD ELSE NULL END;
END $$;

CREATE TRIGGER deployment_env_no_update_delete BEFORE UPDATE OR DELETE ON deployment_env
  FOR EACH ROW EXECUTE FUNCTION deployment_env_is_fixed();
CREATE TRIGGER deployment_env_no_truncate BEFORE TRUNCATE ON deployment_env
  FOR EACH STATEMENT EXECUTE FUNCTION deployment_env_is_fixed();

-- Feature flags that the database itself enforces. child_profiles stays OFF in production until the client
-- defines verifiable parental consent (a tick box is not verifiable consent).
CREATE TABLE feature_flag (
  key text PRIMARY KEY CHECK (key ~ '^[a-z_]{1,64}$'),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO feature_flag (key, enabled) VALUES ('child_profiles', false);

-- "Today" for every date rule: the India calendar day of an instant (decision Q3). Rules take the instant as an
-- argument so tests and the parity run can fix it; production passes now().
CREATE FUNCTION app_today(at timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT (at AT TIME ZONE 'Asia/Kolkata')::date $$;

-- Down Migration
DROP FUNCTION app_today(timestamptz);
DROP TABLE feature_flag;
DROP TABLE deployment_env;
DROP FUNCTION deployment_env_is_fixed();
