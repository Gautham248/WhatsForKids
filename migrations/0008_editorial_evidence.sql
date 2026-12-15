-- Up Migration
CREATE TABLE editorial_profile (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id     uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  version        integer NOT NULL,
  state          profile_state NOT NULL DEFAULT 'draft',
  intro          text NOT NULL DEFAULT '',
  points         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(points) = 'array'),      -- 3 x {title, body}
  play_ideas     jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(play_ideas) = 'array'),  -- 3 x {title, prompt}
  play_source    text NOT NULL DEFAULT 'type' CHECK (play_source IN ('product','type')),
  why_picked     text NOT NULL DEFAULT '',
  best_for_band  text REFERENCES age_band(slug),
  source_labels  jsonb NOT NULL DEFAULT '{}',           -- per section: 'AI draft' | 'Curator' | 'Brand page'
  drafted_by     text NOT NULL,                         -- 'llm:<model>' or user id
  approved_by    uuid REFERENCES app_user(id),
  approved_at    timestamptz,
  UNIQUE (product_id, version),
  CHECK (state <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);

CREATE VIEW editorial_profile_current AS               -- only the latest approved version renders
SELECT DISTINCT ON (product_id) *
FROM editorial_profile
WHERE state = 'approved'
ORDER BY product_id, version DESC;

CREATE TABLE reason_line (                              -- the card reason is chosen from these; never generated
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  tag           reason_tag NOT NULL,
  interest_slug text REFERENCES interest_tag(slug),
  text          text NOT NULL,
  approved_by   uuid REFERENCES app_user(id),
  approved_at   timestamptz,
  CHECK (tag <> 'interest' OR interest_slug IS NOT NULL)
);
CREATE INDEX reason_line_by_product ON reason_line (product_id) WHERE approved_at IS NOT NULL;

CREATE TABLE evidence (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id         uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  claim_type         claim_type NOT NULL,
  claim_text         text NOT NULL,
  document_asset_id  uuid REFERENCES asset(id),
  issued_on          date NOT NULL,
  expires_on         date,                                -- null = does not expire
  approver_id        uuid REFERENCES app_user(id),
  approved_at        timestamptz,
  status             evidence_status NOT NULL DEFAULT 'pending',
  CHECK (status <> 'approved' OR (approver_id IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX evidence_by_product ON evidence (product_id, claim_type);
-- evidence_current (the only source for "What we checked") is defined with the other date rules in 0014.

-- Down Migration
DROP TABLE evidence;
DROP TABLE reason_line;
DROP VIEW editorial_profile_current;
DROP TABLE editorial_profile;
