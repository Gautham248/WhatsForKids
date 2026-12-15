-- Up Migration
-- M2-T02 (plans/m2-plan.md 3.5, finding M2F2): an import run keeps what it did, not only how many rows it applied.
-- A product import reports created, updated and unchanged rows and its warnings (more than 3 interests); a sales
-- import sets rows_created to the rows it inserted. rows_ok stays the total, so M1's readers keep working.
-- The app role's rights on import_run are table-wide (0022), so they cover these columns.

ALTER TABLE import_run
  ADD COLUMN rows_created   integer NOT NULL DEFAULT 0 CHECK (rows_created >= 0),
  ADD COLUMN rows_updated   integer NOT NULL DEFAULT 0 CHECK (rows_updated >= 0),
  ADD COLUMN rows_unchanged integer NOT NULL DEFAULT 0 CHECK (rows_unchanged >= 0),
  -- Line, column, code and a fixed message per warning: never a cell's value, like errors.
  ADD COLUMN warnings       jsonb   NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(warnings) = 'array');

-- Down Migration
ALTER TABLE import_run DROP COLUMN warnings, DROP COLUMN rows_unchanged, DROP COLUMN rows_updated, DROP COLUMN rows_created;
