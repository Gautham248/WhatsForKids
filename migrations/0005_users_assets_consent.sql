-- Up Migration
CREATE TABLE app_user (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_sub  text NOT NULL UNIQUE,
  email       text NOT NULL,
  name        text,
  role        user_role NOT NULL DEFAULT 'parent',   -- staff roles come from an allowlist
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

CREATE TABLE asset (                                -- evidence PDFs, product photos, authorisation letters
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('evidence_pdf', 'photo', 'authorisation')),
  storage_key  text NOT NULL UNIQUE,                -- private bucket key; documents are served by signed URL only
  mime         text NOT NULL,
  bytes        bigint NOT NULL,
  sha256       text NOT NULL,
  uploaded_by  uuid REFERENCES app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE consent_record (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  notice_version      text NOT NULL,
  notice_text_hash    text NOT NULL,
  given_at            timestamptz NOT NULL DEFAULT now(),
  verification_method text NOT NULL DEFAULT 'declaration',  -- pluggable placeholder: the client defines the standard
  verification_ref    text,
  withdrawn_at        timestamptz
);

-- Down Migration
DROP TABLE consent_record;
DROP TABLE asset;
DROP TABLE app_user;
