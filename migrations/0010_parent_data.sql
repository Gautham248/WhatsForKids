-- Up Migration
-- Parent-side data: coded values only. Child data is minimal and never tracked (DPDP s9(3)): nothing else may
-- reference child_profile except its own interest list.
CREATE TABLE child_profile (                            -- no name, no birth date, no photo, no free text
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  label       text NOT NULL CHECK (label ~ '^Child [1-5]$'),  -- fixed labels, never a name
  age_band    text NOT NULL REFERENCES age_band(slug),
  consent_id  uuid NOT NULL REFERENCES consent_record(id),
  UNIQUE (user_id, label)
);
CREATE TABLE child_profile_interest (
  child_profile_id uuid NOT NULL REFERENCES child_profile(id) ON DELETE CASCADE,
  interest_slug    text NOT NULL REFERENCES interest_tag(slug),
  PRIMARY KEY (child_profile_id, interest_slug)
);

-- Child profiles stay off until the client defines verifiable parental consent.
CREATE FUNCTION child_profiles_enabled_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE((SELECT enabled FROM feature_flag WHERE key = 'child_profiles'), false) THEN
    RAISE EXCEPTION 'child profiles are turned off' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER child_profile_flag BEFORE INSERT ON child_profile
  FOR EACH ROW EXECUTE FUNCTION child_profiles_enabled_check();

CREATE TABLE wishlist (                                 -- shareable list built from saved items
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  share_code text NOT NULL UNIQUE,                       -- random token in the link; carries no data
  title      text NOT NULL CHECK (title IN ('Birthday list','Festival list','Wishlist')),  -- preset, no free text
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE wishlist_item (
  wishlist_id uuid NOT NULL REFERENCES wishlist(id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  bought_at   timestamptz,
  PRIMARY KEY (wishlist_id, product_id)
);

CREATE TABLE saved_item (
  user_id    uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  saved_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE history_entry (                            -- slots + product ids. Not raw chat. Not linked to a child.
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  slots       jsonb NOT NULL CHECK (slots_are_coded(slots)),
  product_ids uuid[] NOT NULL
);
CREATE INDEX history_by_user ON history_entry (user_id, at DESC);

CREATE TABLE deletion_request (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL,                            -- no FK: the user row is deleted by the request
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

-- Down Migration
DROP TABLE deletion_request;
DROP TABLE history_entry;
DROP TABLE saved_item;
DROP TABLE wishlist_item;
DROP TABLE wishlist;
DROP TRIGGER child_profile_flag ON child_profile;
DROP FUNCTION child_profiles_enabled_check();
DROP TABLE child_profile_interest;
DROP TABLE child_profile;
