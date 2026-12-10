-- Up Migration
-- One row per CSV file a curator uploads (catalogue or brand sales). A file is applied all-or-nothing (PD16).
-- errors holds row numbers, column names and codes; never more text than the curator's own cell values.
CREATE TABLE import_run (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('products', 'sales')),
  file_key    text NOT NULL,                            -- private object-storage key of the uploaded file
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  rows_ok     integer NOT NULL DEFAULT 0,
  errors      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(errors) = 'array'),
  created_by  uuid REFERENCES app_user(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX import_run_recent ON import_run (created_at DESC);

-- Down Migration
DROP TABLE import_run;
