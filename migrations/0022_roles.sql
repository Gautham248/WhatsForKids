-- Up Migration
-- M2-T01b (plans/m2-plan.md 5.1, finding M2F5): the web app and the worker connect as wfk_app, which owns nothing.
-- Migrations run as the role that already owns the schema (the migration user), so the app cannot drop or disable
-- a trigger (that needs table ownership), run DDL, or change the audit log.
--
-- wfk_app is created once per environment by the Postgres superuser (docs/runbooks/deploy.md, "Database roles"),
-- because CREATE ROLE needs rights the migration user should not have. This migration only grants.
--
-- Every table and view has an explicit decision; backend/test/schema/staff.spec.ts fails on a table without one. New tables
-- get no rights by default: the migration that creates a table grants what the app needs.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wfk_app') THEN
    RAISE EXCEPTION 'role wfk_app does not exist: create it first (docs/runbooks/deploy.md, "Database roles")';
  END IF;
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO wfk_app;

-- Read and write: everything the app and the worker change at runtime.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  app_user, asset, brand, brand_authorisation, brand_sales_report, catalogue_state, cdn_purge_outbox, chat,
  child_profile, child_profile_interest, consent_record, deletion_request, editorial_profile, evidence, feature_flag,
  guest_device_day, history_entry, import_run, llm_usage, metrics_daily_rollup, ops_setting, product,
  product_impression_day, product_interest, product_occasion, product_status_log, purchase_route, reason_line,
  redirect_event, saved_item, scrape_diff, scrape_fixture, scrape_run, scrape_site, scrape_snapshot, session,
  spend_alert, staff_allowlist, staff_session, wishlist, wishlist_item
TO wfk_app;

-- Read only: the controlled vocabulary (a new value is a new migration), the environment name (set once by
-- db:init) and the migration history (read by the startup check).
GRANT SELECT ON age_band, budget_cap, category, interest_tag, occasion, deployment_env, pgmigrations TO wfk_app;

-- Views: read only. A view reads its tables with its owner's rights, so the app needs no grant on what is behind it.
GRANT SELECT ON product_visible, product_age_band, editorial_profile_current, evidence_current, redirect_counted,
  metrics_daily, metrics_product TO wfk_app;

-- Append only: no UPDATE or DELETE grant, on top of the triggers from 0021.
GRANT SELECT, INSERT ON audit_log TO wfk_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO wfk_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO wfk_app;

-- Down Migration
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM wfk_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM wfk_app;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM wfk_app;
REVOKE USAGE ON SCHEMA public FROM wfk_app;
