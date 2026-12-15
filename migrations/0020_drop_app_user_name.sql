-- Up Migration
-- Finding F34: app_user.name held the Google display name. Nothing in the product needs it, so it is not stored
-- (DPDP data minimisation). Staff and parents are identified by google_sub and email only. Nothing wrote the column.
ALTER TABLE app_user DROP COLUMN name;

-- Down Migration
-- The column comes back empty: the names were never kept anywhere else.
ALTER TABLE app_user ADD COLUMN name text;
