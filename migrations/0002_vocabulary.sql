-- Up Migration
-- Shared vocabulary: the contract between the parser and the catalogue. Values are seeded in 0003 only.
CREATE TABLE age_band (
  slug        text PRIMARY KEY,                 -- '0-2','3-5','6-8','9-12','13+'
  label       text NOT NULL,
  min_months  int  NOT NULL,
  max_months  int  NOT NULL,
  sort        int  NOT NULL UNIQUE,
  CHECK (min_months >= 0 AND max_months > min_months)
);

CREATE TABLE budget_cap (
  cap_inr  int PRIMARY KEY,                     -- 500, 1000, 2000, 5000
  label    text NOT NULL
);

CREATE TABLE category (
  slug        text PRIMARY KEY,
  name        text NOT NULL,
  parent_slug text REFERENCES category(slug),
  synonyms    text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE interest_tag (
  slug      text PRIMARY KEY,
  name      text NOT NULL,
  synonyms  text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE occasion (
  slug     text PRIMARY KEY,                    -- birthday, festival, return_gift
  name     text NOT NULL,
  synonyms text[] NOT NULL DEFAULT '{}'
);

-- Slots are the only thing stored about a conversation (hard constraint 1). This CHECK makes free text unable to
-- fit: every value must have the shape of a coded value. A CHECK cannot read lookup tables, so slug membership is
-- checked by shape here and by membership in the app (validateSlots in packages/core). Keep the key list in sync
-- with `Slots` in packages/core/src/types.ts.
CREATE FUNCTION slots_are_coded(s jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT jsonb_typeof(s) = 'object'
     AND (s - ARRAY['age','category','budget','interests','recipient','occasion','gender','personalisable']) = '{}'::jsonb
     AND (NOT s ? 'age'       OR s->>'age' IN ('0-2','3-5','6-8','9-12','13+') AND jsonb_typeof(s->'age') = 'string')
     AND (NOT s ? 'budget'    OR jsonb_typeof(s->'budget') = 'number' AND s->>'budget' IN ('500','1000','2000','5000'))
     AND (NOT s ? 'category'  OR jsonb_typeof(s->'category') = 'string' AND s->>'category' ~ '^[a-z_]{1,32}$')
     AND (NOT s ? 'interests' OR jsonb_typeof(s->'interests') = 'array'
          AND jsonb_array_length(s->'interests') <= 2
          AND NOT jsonb_path_exists(s->'interests', '$[*] ? (@.type() != "string" || !(@ like_regex "^[a-z_]{1,32}$"))'))
     AND (NOT s ? 'recipient' OR jsonb_typeof(s->'recipient') = 'string' AND s->>'recipient' IN ('own','gift'))
     AND (NOT s ? 'occasion'  OR jsonb_typeof(s->'occasion') = 'string' AND s->>'occasion' IN ('birthday','festival','return_gift'))
     -- gender only words replies; it is never a filter or a ranking input (hard constraint 4).
     AND (NOT s ? 'gender'    OR jsonb_typeof(s->'gender') = 'string' AND s->>'gender' IN ('boy','girl'))
     AND (NOT s ? 'personalisable' OR jsonb_typeof(s->'personalisable') = 'boolean')
     AND octet_length(s::text) < 256
$$;

-- Down Migration
DROP FUNCTION slots_are_coded(jsonb);
DROP TABLE occasion;
DROP TABLE interest_tag;
DROP TABLE category;
DROP TABLE budget_cap;
DROP TABLE age_band;
