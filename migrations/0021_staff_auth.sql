-- Up Migration
-- M2-T01 (plans/m2-plan.md 2.2, 2.5, 5): staff allowlist, staff sessions, session lengths, and an append-only
-- audit log. Staff roles come from staff_allowlist on every request; app_user.role is a copy set at sign-in.

CREATE TABLE staff_allowlist (
  email_lower  text PRIMARY KEY CHECK (email_lower = lower(email_lower) AND email_lower LIKE '%_@_%'),
  role         user_role NOT NULL CHECK (role <> 'parent'),
  added_by     uuid REFERENCES app_user(id),        -- empty only for the first owner, added by staff:add
  added_at     timestamptz NOT NULL DEFAULT now()
);

-- The cookie holds a random 32-byte token; only its SHA-256 is stored, so a copy of this table opens no session.
CREATE TABLE staff_session (
  id            bytea PRIMARY KEY CHECK (octet_length(id) = 32),
  user_id       uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX staff_session_live_by_user ON staff_session (user_id) WHERE revoked_at IS NULL;

-- Absolute lifetime and idle timeout (decision Q-M2-3: 12 hours and 2 hours).
ALTER TABLE ops_setting
  ADD COLUMN staff_session_hours smallint NOT NULL DEFAULT 12 CHECK (staff_session_hours BETWEEN 1 AND 24),
  ADD COLUMN staff_idle_minutes  smallint NOT NULL DEFAULT 120 CHECK (staff_idle_minutes BETWEEN 15 AND 720);

-- The transaction that wrote each audit row. The four-eyes override (0023) looks for its audit row in the same
-- transaction as the approval, so an override cannot be prepared ahead of time or reused.
ALTER TABLE audit_log ADD COLUMN txid xid8 NOT NULL DEFAULT pg_current_xact_id();
CREATE INDEX audit_by_txid ON audit_log (txid, action);

-- Append-only (finding M2F5). The app role cannot drop or disable these triggers (0022: it owns no table).
-- actor_id keeps its default ON DELETE NO ACTION: a user with audit rows cannot be deleted, and the delete fails on
-- the foreign key before any trigger here runs. Staff leave by removal from staff_allowlist, not by deletion.
CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();

-- Finding M2F6: documents are streamed to signed-in staff, not served by signed URL (plans/m2-plan.md 4.2).
COMMENT ON COLUMN asset.storage_key IS
  'Private bucket key. Evidence and authorisation letters are served only through /files/:assetId to signed-in staff; photos of visible products through /img/:assetId.';

-- Down Migration
COMMENT ON COLUMN asset.storage_key IS NULL;
DROP TRIGGER audit_log_no_truncate ON audit_log;
DROP TRIGGER audit_log_no_update_delete ON audit_log;
DROP FUNCTION audit_log_append_only();
DROP INDEX audit_by_txid;
ALTER TABLE audit_log DROP COLUMN txid;
ALTER TABLE ops_setting DROP COLUMN staff_idle_minutes, DROP COLUMN staff_session_hours;
DROP TABLE staff_session;
DROP TABLE staff_allowlist;
