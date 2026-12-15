-- What's for Kids: production database schema (Postgres 16). GENERATED: do not edit.
-- Made by `npm -w backend run db:dump-schema` from a database migrated with every file in migrations/ (the source
-- of truth; the reasons for each table and column are comments in the migration that creates it).
-- CI runs `npm -w backend run db:dump-schema -- --check` and fails if this file is out of date.

--
-- PostgreSQL database dump
--

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;

--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';

--
-- Name: claim_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.claim_type AS ENUM (
    'safety_cert',
    'material',
    'age_suitability',
    'developmental'
);

--
-- Name: diff_field; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.diff_field AS ENUM (
    'price',
    'availability'
);

--
-- Name: diff_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.diff_status AS ENUM (
    'pending',
    'approved',
    'rejected'
);

--
-- Name: evidence_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.evidence_status AS ENUM (
    'pending',
    'approved',
    'rejected'
);

--
-- Name: platform_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.platform_type AS ENUM (
    'shopify',
    'schema_org',
    'csv',
    'custom'
);

--
-- Name: product_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.product_status AS ENUM (
    'discovered',
    'screened',
    'selected',
    'evidence_check',
    'expert_review',
    'commercial_onboarding',
    'published',
    'suspended'
);

--
-- Name: profile_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.profile_state AS ENUM (
    'draft',
    'approved'
);

--
-- Name: reason_tag; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.reason_tag AS ENUM (
    'gift',
    'age_fit',
    'budget',
    'skill',
    'interest'
);

--
-- Name: recipient_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.recipient_kind AS ENUM (
    'own',
    'gift'
);

--
-- Name: route_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.route_kind AS ENUM (
    'affiliate',
    'referral',
    'direct',
    'none'
);

--
-- Name: route_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.route_status AS ENUM (
    'active',
    'inactive'
);

--
-- Name: user_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.user_role AS ENUM (
    'parent',
    'curator',
    'approver',
    'owner'
);

--
-- Name: app_today(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.app_today(at timestamp with time zone) RETURNS date
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$ SELECT (at AT TIME ZONE 'Asia/Kolkata')::date $$;

--
-- Name: asserted_claims(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.asserted_claims(pid uuid) RETURNS public.claim_type[]
    LANGUAGE sql STABLE
    AS $$
  SELECT coalesce((SELECT claims_in_texts(p.material, page_texts(p.id, p.short_description)) FROM product p WHERE p.id = pid), '{}')
$$;

--
-- Name: audit_log_append_only(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP USING ERRCODE = 'P0001';
END $$;

--
-- Name: bump_catalogue_version(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bump_catalogue_version() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE catalogue_state SET version = version + 1;
  RETURN NULL;
END $$;

--
-- Name: child_profile_consent_check(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.child_profile_consent_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM consent_record c
                 WHERE c.id = NEW.consent_id AND c.user_id = NEW.user_id AND c.withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'a child profile needs current consent from the same parent' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

--
-- Name: child_profiles_enabled_check(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.child_profiles_enabled_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT COALESCE((SELECT enabled FROM feature_flag WHERE key = 'child_profiles'), false) THEN
    RAISE EXCEPTION 'child profiles are turned off' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

--
-- Name: claims_in_texts(text, text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claims_in_texts(material text, texts text[]) RETURNS public.claim_type[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT ARRAY['age_suitability']::claim_type[]
    || CASE WHEN coalesce(material, '') <> '' THEN ARRAY['material']::claim_type[] ELSE '{}' END
    || CASE WHEN EXISTS (SELECT 1 FROM unnest(texts) t
                         WHERE t ~* '\y(isi|bis|certified|certification|non-?toxic|bpa[- ]?free|safety[- ]tested|lead[- ]free|child[- ]safe)\y')
            THEN ARRAY['safety_cert']::claim_type[] ELSE '{}' END
    || CASE WHEN EXISTS (SELECT 1 FROM unnest(texts) t
                         WHERE t ~* '\y(develops?|improves?|boosts?|enhances?|builds? (fine|gross)|helps (your )?(child|kids?) (to )?(learn|develop))\y')
            THEN ARRAY['developmental']::claim_type[] ELSE '{}' END
$$;

--
-- Name: consent_withdrawn_delete_profiles(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.consent_withdrawn_delete_profiles() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.withdrawn_at IS NOT NULL AND NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at THEN
    RAISE EXCEPTION 'a consent withdrawal cannot be changed or undone; record new consent instead' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL THEN
    DELETE FROM child_profile WHERE user_id = NEW.user_id;
  END IF;
  RETURN NEW;
END $$;

--
-- Name: deployment_env_is_fixed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.deployment_env_is_fixed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: enforce_publish_gate(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_publish_gate() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE bad text;
BEGIN
  IF NEW.status = 'published' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'published') THEN
    SELECT string_agg(g.label, '; ') INTO bad FROM publish_gate_at(NEW.id, now()) g WHERE NOT g.ok;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'Publish gate failed: %', bad USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;

--
-- Name: enqueue_child_purge(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_child_purge() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (OLD.product_id, TG_ARGV[0]);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.product_id, TG_ARGV[0]);
  END IF;
  RETURN NULL;
END $$;

--
-- Name: enqueue_product_purge(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_product_purge() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'published' THEN INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (OLD.id, 'product'); END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status = 'published' THEN INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.id, 'product'); END IF;
  ELSIF (OLD.status = 'published' OR NEW.status = 'published')
        AND (to_jsonb(OLD) - 'last_checked_at' - 'asserted_claims') IS DISTINCT FROM (to_jsonb(NEW) - 'last_checked_at' - 'asserted_claims') THEN
    INSERT INTO cdn_purge_outbox (product_id, reason) VALUES (NEW.id, 'product');
  END IF;
  RETURN NULL;
END $$;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: evidence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    claim_type public.claim_type NOT NULL,
    claim_text text NOT NULL,
    document_asset_id uuid,
    issued_on date NOT NULL,
    expires_on date,
    approver_id uuid,
    approved_at timestamp with time zone,
    status public.evidence_status DEFAULT 'pending'::public.evidence_status NOT NULL,
    CONSTRAINT evidence_check CHECK (((status <> 'approved'::public.evidence_status) OR ((approver_id IS NOT NULL) AND (approved_at IS NOT NULL))))
);

--
-- Name: evidence_current_at(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.evidence_current_at(at timestamp with time zone) RETURNS SETOF public.evidence
    LANGUAGE sql STABLE
    AS $$
  SELECT * FROM evidence WHERE status = 'approved' AND (expires_on IS NULL OR expires_on >= app_today(at))
$$;

--
-- Name: missing_evidence(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.missing_evidence(pid uuid) RETURNS public.claim_type[]
    LANGUAGE sql STABLE
    AS $$ SELECT missing_evidence_at(pid, now()) $$;

--
-- Name: missing_evidence_at(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.missing_evidence_at(pid uuid, at timestamp with time zone) RETURNS public.claim_type[]
    LANGUAGE sql STABLE
    AS $$
  SELECT COALESCE(array_agg(c ORDER BY c), '{}')
  FROM product p, unnest(p.asserted_claims) AS c
  WHERE p.id = pid
    AND NOT EXISTS (SELECT 1 FROM evidence_current_at(at) e WHERE e.product_id = pid AND e.claim_type = c)
$$;

--
-- Name: page_texts(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.page_texts(pid uuid, short_description text) RETURNS text[]
    LANGUAGE sql STABLE
    AS $$
  SELECT ARRAY[short_description] || coalesce((
    SELECT ARRAY[e.intro, e.why_picked]
      || ARRAY(SELECT coalesce(x->>'title', '') || ' ' || coalesce(x->>'body', '')   FROM jsonb_array_elements(e.points) x)
      || ARRAY(SELECT coalesce(x->>'title', '') || ' ' || coalesce(x->>'prompt', '') FROM jsonb_array_elements(e.play_ideas) x)
    FROM editorial_profile_current e WHERE e.product_id = pid), '{}')
$$;

--
-- Name: product_set_asserted_claims(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.product_set_asserted_claims() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.asserted_claims := claims_in_texts(NEW.material, page_texts(NEW.id, NEW.short_description));
  RETURN NEW;
END $$;

--
-- Name: product; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    brand_id uuid NOT NULL,
    source_url text NOT NULL,
    name text NOT NULL,
    price_paise integer NOT NULL,
    price_as_of date NOT NULL,
    photo_asset_id uuid,
    category_slug text,
    age_min_months integer,
    age_max_months integer,
    material text DEFAULT ''::text NOT NULL,
    pieces text DEFAULT ''::text NOT NULL,
    availability_note text DEFAULT ''::text NOT NULL,
    cleaning text DEFAULT ''::text NOT NULL,
    short_description text DEFAULT ''::text NOT NULL,
    giftable boolean DEFAULT false NOT NULL,
    curator_boost smallint DEFAULT 0 NOT NULL,
    personalisation_note text,
    sponsored_until date,
    status public.product_status DEFAULT 'discovered'::public.product_status NOT NULL,
    last_checked_at timestamp with time zone DEFAULT now() NOT NULL,
    suspended_reason text,
    synthetic boolean DEFAULT false NOT NULL,
    legacy_ref text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    asserted_claims public.claim_type[] DEFAULT ARRAY['age_suitability'::public.claim_type] NOT NULL,
    CONSTRAINT product_age_min_months_check CHECK (((age_min_months IS NULL) OR (age_min_months >= 0))),
    CONSTRAINT product_check CHECK (((age_min_months IS NULL) OR (age_max_months IS NULL) OR (age_max_months > age_min_months))),
    CONSTRAINT product_check1 CHECK (((status <> 'suspended'::public.product_status) OR (suspended_reason IS NOT NULL))),
    CONSTRAINT product_curator_boost_check CHECK (((curator_boost >= 0) AND (curator_boost <= 10))),
    CONSTRAINT product_price_paise_check CHECK ((price_paise > 0))
);

--
-- Name: product_visible_at(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.product_visible_at(at timestamp with time zone) RETURNS SETOF public.product
    LANGUAGE sql STABLE
    AS $$
  SELECT p.* FROM product p
  WHERE p.status = 'published'
    AND p.photo_asset_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at))
    AND app_today(at) - app_today(p.last_checked_at) <= 30
    AND EXISTS (SELECT 1 FROM purchase_route r WHERE r.product_id = p.id AND r.status = 'active')
    AND NOT EXISTS (
      SELECT 1 FROM unnest(p.asserted_claims) AS c
      WHERE NOT EXISTS (SELECT 1 FROM evidence e
                        WHERE e.product_id = p.id AND e.claim_type = c AND e.status = 'approved'
                          AND (e.expires_on IS NULL OR e.expires_on >= app_today(at))))
$$;

--
-- Name: profile_refresh_asserted_claims(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.profile_refresh_asserted_claims() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  ids uuid[] := ARRAY[CASE WHEN TG_OP <> 'INSERT' THEN OLD.product_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.product_id END];
BEGIN
  IF EXISTS (SELECT 1 FROM product p WHERE p.id = ANY(ids)
             AND p.asserted_claims IS DISTINCT FROM claims_in_texts(p.material, page_texts(p.id, p.short_description))) THEN
    UPDATE product p SET asserted_claims = p.asserted_claims WHERE p.id = ANY(ids);
  END IF;
  RETURN NULL;
END $$;

--
-- Name: publish_gate(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.publish_gate(pid uuid) RETURNS TABLE(key text, label text, ok boolean, detail text)
    LANGUAGE sql STABLE
    AS $$ SELECT * FROM publish_gate_at(pid, now()) $$;

--
-- Name: publish_gate_at(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.publish_gate_at(pid uuid, at timestamp with time zone) RETURNS TABLE(key text, label text, ok boolean, detail text)
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  p         product%ROWTYPE;
  miss      claim_type[];
  n_reasons int;
  r         purchase_route%ROWTYPE;
BEGIN
  SELECT * INTO p FROM product WHERE id = pid;
  SELECT * INTO r FROM purchase_route WHERE product_id = pid AND status = 'active';
  SELECT count(*) INTO n_reasons FROM reason_line WHERE product_id = pid AND approved_at IS NOT NULL;
  miss := missing_evidence_at(pid, at);

  RETURN QUERY VALUES
    ('name',     'Name and brand set',                   coalesce(length(trim(p.name)) > 0 AND p.brand_id IS NOT NULL, false), coalesce(p.name, '(no product)')),
    ('photo',    'Photo set',                            p.photo_asset_id IS NOT NULL, coalesce(p.photo_asset_id::text, 'no photo')),
    ('age',      'Age band set',                         p.age_min_months IS NOT NULL AND p.age_max_months IS NOT NULL, coalesce(p.age_min_months::text, '?') || '-' || coalesce(p.age_max_months::text, '?') || ' months'),
    ('price',    'Price and as-of date set',             coalesce(p.price_paise > 0 AND p.price_as_of IS NOT NULL, false), coalesce(p.price_paise::text, '?') || ' paise as of ' || coalesce(p.price_as_of::text, '?')),
    ('url',      'Source URL set',                       coalesce(p.source_url ~ '^https?://', false), coalesce(p.source_url, '')),
    ('category', 'Category set',                         p.category_slug IS NOT NULL, coalesce(p.category_slug, 'none')),
    ('auth',     'Brand authorisation current',          EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at)), 'brand ' || coalesce(p.brand_id::text, '?')),
    ('profile',  'Editorial profile approved',           EXISTS (SELECT 1 FROM editorial_profile_current e WHERE e.product_id = pid), 'latest approved version'),
    ('reasons',  'At least 3 approved reason lines',     n_reasons >= 3, n_reasons::text || ' approved'),
    ('route',    'Active purchase route and disclosure', r.id IS NOT NULL AND length(r.disclosure_text) > 10, coalesce(r.kind::text, 'no route')),
    ('evidence', 'Evidence for every restricted claim',  cardinality(miss) = 0,
                 CASE WHEN cardinality(miss) = 0 THEN 'covered' ELSE 'missing or expired: ' || array_to_string(miss, ', ') END);
END $$;

--
-- Name: reject_synthetic_in_production(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_synthetic_in_production() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  test_host constant text := '^https?://[^/]*\.(example|test|invalid)(/|:|$)';
  bad boolean;
BEGIN
  IF COALESCE((SELECT env FROM deployment_env), 'production') <> 'production' THEN
    RETURN NEW;
  END IF;
  -- Separate branches: PL/pgSQL resolves every NEW.field in an expression, and brand has no legacy_ref.
  IF TG_TABLE_NAME = 'product' THEN
    bad := NEW.synthetic OR COALESCE(NEW.legacy_ref LIKE 'syn-%', false) OR NEW.source_url ~* test_host;
  ELSE
    bad := NEW.synthetic OR NEW.url ~* test_host;
  END IF;
  IF bad THEN
    RAISE EXCEPTION 'synthetic data is not allowed in production (% %)', TG_TABLE_NAME, NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $_$;

--
-- Name: slots_are_coded(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.slots_are_coded(s jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $_$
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
$_$;

--
-- Name: sweep_catalogue(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sweep_catalogue() RETURNS TABLE(suspended_id uuid, suspended_why text)
    LANGUAGE sql
    AS $$ SELECT * FROM sweep_catalogue_at(now()) $$;

--
-- Name: sweep_catalogue_at(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sweep_catalogue_at(at timestamp with time zone) RETURNS TABLE(suspended_id uuid, suspended_why text)
    LANGUAGE plpgsql
    AS $$
BEGIN
  RETURN QUERY
  WITH bad AS (
    SELECT p.id,
           CASE
             WHEN p.photo_asset_id IS NULL THEN 'No photo'
             WHEN NOT EXISTS (SELECT 1 FROM brand_authorisation a WHERE a.brand_id = p.brand_id AND a.expires_on >= app_today(at)) THEN 'Brand authorisation missing or expired'
             WHEN app_today(at) - app_today(p.last_checked_at) > 30 THEN 'Stale: not refreshed for more than 30 days'
             WHEN NOT EXISTS (SELECT 1 FROM purchase_route r WHERE r.product_id = p.id AND r.status = 'active') THEN 'No active purchase route'
             ELSE 'Evidence missing or expired: ' || array_to_string(missing_evidence_at(p.id, at), ', ')
           END AS why
    FROM product p
    WHERE p.status = 'published'
      AND NOT EXISTS (SELECT 1 FROM product_visible_at(at) v WHERE v.id = p.id)
  ), upd AS (
    UPDATE product p SET status = 'suspended', suspended_reason = bad.why
    FROM bad WHERE p.id = bad.id
    RETURNING p.id, bad.why
  ), logged AS (
    INSERT INTO product_status_log (product_id, from_status, to_status, reason)
    SELECT upd.id, 'published', 'suspended', upd.why FROM upd
    RETURNING product_id
  )
  SELECT upd.id, upd.why FROM upd;
END $$;

--
-- Name: age_band; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.age_band (
    slug text NOT NULL,
    label text NOT NULL,
    min_months integer NOT NULL,
    max_months integer NOT NULL,
    sort integer NOT NULL,
    CONSTRAINT age_band_check CHECK (((min_months >= 0) AND (max_months > min_months)))
);

--
-- Name: app_user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_user (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    google_sub text NOT NULL,
    email text NOT NULL,
    role public.user_role DEFAULT 'parent'::public.user_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone
);

--
-- Name: asset; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.asset (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    storage_key text NOT NULL,
    mime text NOT NULL,
    bytes bigint NOT NULL,
    sha256 text NOT NULL,
    uploaded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT asset_kind_check CHECK ((kind = ANY (ARRAY['evidence_pdf'::text, 'photo'::text, 'authorisation'::text])))
);

--
-- Name: COLUMN asset.storage_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.asset.storage_key IS 'Private bucket key. Evidence and authorisation letters are served only through /files/:assetId to signed-in staff; photos of visible products through /img/:assetId.';

--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id bigint NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    entity text NOT NULL,
    entity_id text,
    before jsonb,
    after jsonb,
    at timestamp with time zone DEFAULT now() NOT NULL,
    txid xid8 DEFAULT pg_current_xact_id() NOT NULL
);

--
-- Name: audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: audit_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_log_id_seq OWNED BY public.audit_log.id;

--
-- Name: brand; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.brand (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    url text NOT NULL,
    platform public.platform_type NOT NULL,
    terms text DEFAULT ''::text NOT NULL,
    notes text,
    synthetic boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: brand_authorisation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.brand_authorisation (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    brand_id uuid NOT NULL,
    document_asset_id uuid,
    scope_prefixes text[] DEFAULT '{}'::text[] NOT NULL,
    granted_on date NOT NULL,
    expires_on date NOT NULL,
    recorded_by uuid,
    CONSTRAINT brand_authorisation_check CHECK ((expires_on > granted_on))
);

--
-- Name: brand_sales_report; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.brand_sales_report (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    brand_id uuid NOT NULL,
    product_id uuid NOT NULL,
    order_ref text NOT NULL,
    sold_on date NOT NULL,
    amount_paise bigint NOT NULL,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT brand_sales_report_amount_paise_check CHECK ((amount_paise > 0))
);

--
-- Name: budget_cap; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.budget_cap (
    cap_inr integer NOT NULL,
    label text NOT NULL
);

--
-- Name: catalogue_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalogue_state (
    singleton boolean DEFAULT true NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    CONSTRAINT catalogue_state_singleton_check CHECK (singleton)
);

--
-- Name: category; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.category (
    slug text NOT NULL,
    name text NOT NULL,
    parent_slug text,
    synonyms text[] DEFAULT '{}'::text[] NOT NULL
);

--
-- Name: cdn_purge_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cdn_purge_outbox (
    id bigint NOT NULL,
    product_id uuid NOT NULL,
    reason text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cdn_purge_outbox_reason_check CHECK ((reason = ANY (ARRAY['product'::text, 'evidence'::text, 'route'::text, 'profile'::text, 'reasons'::text])))
);

--
-- Name: cdn_purge_outbox_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.cdn_purge_outbox_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: cdn_purge_outbox_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.cdn_purge_outbox_id_seq OWNED BY public.cdn_purge_outbox.id;

--
-- Name: chat; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat (
    id text NOT NULL,
    session_id text,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    turn_count integer DEFAULT 0 NOT NULL,
    typed_count integer DEFAULT 0 NOT NULL,
    tap_count integer DEFAULT 0 NOT NULL
);

--
-- Name: child_profile; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.child_profile (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    label text NOT NULL,
    age_band text NOT NULL,
    consent_id uuid NOT NULL,
    CONSTRAINT child_profile_label_check CHECK ((label ~ '^Child [1-5]$'::text))
);

--
-- Name: child_profile_interest; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.child_profile_interest (
    child_profile_id uuid NOT NULL,
    interest_slug text NOT NULL
);

--
-- Name: consent_record; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.consent_record (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    notice_version text NOT NULL,
    notice_text_hash text NOT NULL,
    given_at timestamp with time zone DEFAULT now() NOT NULL,
    verification_method text DEFAULT 'declaration'::text NOT NULL,
    verification_ref text,
    withdrawn_at timestamp with time zone
);

--
-- Name: deletion_request; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.deletion_request (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone
);

--
-- Name: deployment_env; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.deployment_env (
    singleton boolean DEFAULT true NOT NULL,
    env text NOT NULL,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT deployment_env_env_check CHECK ((env = ANY (ARRAY['dev'::text, 'ci'::text, 'staging'::text, 'production'::text]))),
    CONSTRAINT deployment_env_singleton_check CHECK (singleton)
);

--
-- Name: editorial_profile; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.editorial_profile (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    version integer NOT NULL,
    state public.profile_state DEFAULT 'draft'::public.profile_state NOT NULL,
    intro text DEFAULT ''::text NOT NULL,
    points jsonb DEFAULT '[]'::jsonb NOT NULL,
    play_ideas jsonb DEFAULT '[]'::jsonb NOT NULL,
    play_source text DEFAULT 'type'::text NOT NULL,
    why_picked text DEFAULT ''::text NOT NULL,
    best_for_band text,
    source_labels jsonb DEFAULT '{}'::jsonb NOT NULL,
    drafted_by text NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    CONSTRAINT editorial_profile_check CHECK (((state <> 'approved'::public.profile_state) OR ((approved_by IS NOT NULL) AND (approved_at IS NOT NULL)))),
    CONSTRAINT editorial_profile_play_ideas_check CHECK ((jsonb_typeof(play_ideas) = 'array'::text)),
    CONSTRAINT editorial_profile_play_source_check CHECK ((play_source = ANY (ARRAY['product'::text, 'type'::text]))),
    CONSTRAINT editorial_profile_points_check CHECK ((jsonb_typeof(points) = 'array'::text))
);

--
-- Name: editorial_profile_current; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.editorial_profile_current AS
 SELECT DISTINCT ON (product_id) id,
    product_id,
    version,
    state,
    intro,
    points,
    play_ideas,
    play_source,
    why_picked,
    best_for_band,
    source_labels,
    drafted_by,
    approved_by,
    approved_at
   FROM public.editorial_profile
  WHERE (state = 'approved'::public.profile_state)
  ORDER BY product_id, version DESC;

--
-- Name: evidence_current; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.evidence_current AS
 SELECT id,
    product_id,
    claim_type,
    claim_text,
    document_asset_id,
    issued_on,
    expires_on,
    approver_id,
    approved_at,
    status
   FROM public.evidence_current_at(now()) evidence_current_at(id, product_id, claim_type, claim_text, document_asset_id, issued_on, expires_on, approver_id, approved_at, status);

--
-- Name: feature_flag; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feature_flag (
    key text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    CONSTRAINT feature_flag_key_check CHECK ((key ~ '^[a-z_]{1,64}$'::text))
);

--
-- Name: guest_device_day; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.guest_device_day (
    device_hash text NOT NULL,
    day date NOT NULL,
    typed_count integer DEFAULT 0 NOT NULL
);

--
-- Name: history_entry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.history_entry (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    slots jsonb NOT NULL,
    product_ids uuid[] NOT NULL,
    CONSTRAINT history_entry_slots_check CHECK (public.slots_are_coded(slots))
);

--
-- Name: import_run; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.import_run (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    file_key text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    rows_ok integer DEFAULT 0 NOT NULL,
    errors jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    rows_created integer DEFAULT 0 NOT NULL,
    rows_updated integer DEFAULT 0 NOT NULL,
    rows_unchanged integer DEFAULT 0 NOT NULL,
    warnings jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT import_run_errors_check CHECK ((jsonb_typeof(errors) = 'array'::text)),
    CONSTRAINT import_run_kind_check CHECK ((kind = ANY (ARRAY['products'::text, 'sales'::text]))),
    CONSTRAINT import_run_rows_created_check CHECK ((rows_created >= 0)),
    CONSTRAINT import_run_rows_unchanged_check CHECK ((rows_unchanged >= 0)),
    CONSTRAINT import_run_rows_updated_check CHECK ((rows_updated >= 0)),
    CONSTRAINT import_run_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'done'::text, 'failed'::text]))),
    CONSTRAINT import_run_warnings_check CHECK ((jsonb_typeof(warnings) = 'array'::text))
);

--
-- Name: interest_tag; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.interest_tag (
    slug text NOT NULL,
    name text NOT NULL,
    synonyms text[] DEFAULT '{}'::text[] NOT NULL
);

--
-- Name: llm_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.llm_usage (
    day date NOT NULL,
    calls integer DEFAULT 0 NOT NULL,
    tokens_in bigint DEFAULT 0 NOT NULL,
    tokens_out bigint DEFAULT 0 NOT NULL,
    cost_paise bigint DEFAULT 0 NOT NULL
);

--
-- Name: redirect_event; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.redirect_event (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    product_id uuid NOT NULL,
    purchase_route_id uuid NOT NULL,
    "position" smallint,
    session_id text,
    chat_id text,
    source text DEFAULT 'chat'::text NOT NULL,
    sponsored boolean DEFAULT false NOT NULL,
    slots jsonb NOT NULL,
    CONSTRAINT redirect_event_slots_check CHECK (public.slots_are_coded(slots)),
    CONSTRAINT redirect_event_source_check CHECK ((source = ANY (ARRAY['chat'::text, 'wishlist'::text])))
);

--
-- Name: redirect_counted; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.redirect_counted AS
 SELECT id,
    at,
    product_id,
    purchase_route_id,
    "position",
    session_id,
    chat_id,
    source,
    sponsored,
    slots
   FROM public.redirect_event e
  WHERE ((session_id IS NULL) OR (NOT (EXISTS ( SELECT 1
           FROM public.redirect_event d
          WHERE ((d.session_id = e.session_id) AND (d.product_id = e.product_id) AND (d.at <= e.at) AND (d.at > (e.at - '00:00:10'::interval)) AND (ROW(d.at, d.id) < ROW(e.at, e.id)))))));

--
-- Name: metrics_daily; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.metrics_daily AS
 WITH chats AS (
         SELECT public.app_today(chat.started_at) AS day,
            count(*) AS n
           FROM public.chat
          WHERE (chat.turn_count >= 1)
          GROUP BY (public.app_today(chat.started_at))
        ), clicked AS (
         SELECT public.app_today(e.at) AS day,
            count(DISTINCT e.chat_id) AS chats_with_click,
            count(*) AS chat_clicks
           FROM public.redirect_counted e
          WHERE ((e.source = 'chat'::text) AND (e.chat_id IS NOT NULL))
          GROUP BY (public.app_today(e.at))
        ), sessionless AS (
         SELECT public.app_today(e.at) AS day,
            count(*) AS n
           FROM public.redirect_event e
          WHERE (e.session_id IS NULL)
          GROUP BY (public.app_today(e.at))
        ), sales AS (
         SELECT brand_sales_report.sold_on AS day,
            count(*) AS n,
            sum(brand_sales_report.amount_paise) AS paise
           FROM public.brand_sales_report
          GROUP BY brand_sales_report.sold_on
        )
 SELECT d.day,
    c.n AS chats,
    k.chats_with_click,
    round(((k.chats_with_click)::numeric / (NULLIF(c.n, 0))::numeric), 4) AS click_share,
    round(((k.chat_clicks)::numeric / (NULLIF(c.n, 0))::numeric), 4) AS clicks_per_chat,
    s.n AS sales,
    s.paise AS sales_paise,
    n.n AS clicks_without_session
   FROM ((((( SELECT chats.day
           FROM chats
        UNION
         SELECT clicked.day
           FROM clicked
        UNION
         SELECT sales.day
           FROM sales
        UNION
         SELECT sessionless.day
           FROM sessionless) d
     LEFT JOIN chats c USING (day))
     LEFT JOIN clicked k USING (day))
     LEFT JOIN sales s USING (day))
     LEFT JOIN sessionless n USING (day));

--
-- Name: metrics_daily_rollup; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.metrics_daily_rollup (
    day date NOT NULL,
    chats integer DEFAULT 0 NOT NULL,
    chats_with_click integer DEFAULT 0 NOT NULL,
    chat_clicks integer DEFAULT 0 NOT NULL,
    turns_rules integer DEFAULT 0 NOT NULL,
    turns_model integer DEFAULT 0 NOT NULL,
    turns_zero_slot integer DEFAULT 0 NOT NULL,
    turns_no_match integer DEFAULT 0 NOT NULL,
    model_failures integer DEFAULT 0 NOT NULL
);

--
-- Name: metrics_product; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.metrics_product AS
 SELECT p.id AS product_id,
    COALESCE(c.clicks, (0)::bigint) AS clicks,
    COALESCE(s.sales, (0)::bigint) AS sales,
    COALESCE(s.paise, (0)::numeric) AS sales_paise
   FROM ((public.product p
     LEFT JOIN ( SELECT redirect_counted.product_id,
            count(*) AS clicks
           FROM public.redirect_counted
          GROUP BY redirect_counted.product_id) c ON ((c.product_id = p.id)))
     LEFT JOIN ( SELECT brand_sales_report.product_id,
            count(*) AS sales,
            sum(brand_sales_report.amount_paise) AS paise
           FROM public.brand_sales_report
          GROUP BY brand_sales_report.product_id) s ON ((s.product_id = p.id)));

--
-- Name: occasion; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.occasion (
    slug text NOT NULL,
    name text NOT NULL,
    synonyms text[] DEFAULT '{}'::text[] NOT NULL
);

--
-- Name: ops_setting; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ops_setting (
    singleton boolean DEFAULT true NOT NULL,
    limit_specific smallint DEFAULT 3 NOT NULL,
    limit_vague smallint DEFAULT 6 NOT NULL,
    guest_chat_cap smallint DEFAULT 5 NOT NULL,
    user_chat_cap smallint DEFAULT 10 NOT NULL,
    guest_daily_cap smallint DEFAULT 15 NOT NULL,
    pill_tap_cap smallint DEFAULT 40 NOT NULL,
    llm_daily_cap_paise bigint DEFAULT 2500 NOT NULL,
    llm_monthly_paise bigint DEFAULT 50000 NOT NULL,
    llm_disabled boolean DEFAULT false NOT NULL,
    usd_inr_rate numeric(8,2) DEFAULT 95 NOT NULL,
    sponsored_on boolean DEFAULT false NOT NULL,
    exposure_warn_pct smallint DEFAULT 50 NOT NULL,
    min_per_cell smallint DEFAULT 3 NOT NULL,
    staff_session_hours smallint DEFAULT 12 NOT NULL,
    staff_idle_minutes smallint DEFAULT 120 NOT NULL,
    CONSTRAINT ops_setting_limit_specific_check CHECK (((limit_specific >= 1) AND (limit_specific <= 12))),
    CONSTRAINT ops_setting_limit_vague_check CHECK (((limit_vague >= 1) AND (limit_vague <= 12))),
    CONSTRAINT ops_setting_singleton_check CHECK (singleton),
    CONSTRAINT ops_setting_staff_idle_minutes_check CHECK (((staff_idle_minutes >= 15) AND (staff_idle_minutes <= 720))),
    CONSTRAINT ops_setting_staff_session_hours_check CHECK (((staff_session_hours >= 1) AND (staff_session_hours <= 24))),
    CONSTRAINT ops_setting_usd_inr_rate_check CHECK ((usd_inr_rate > (0)::numeric))
);

--
-- Name: product_age_band; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.product_age_band AS
 SELECT p.id AS product_id,
    b.slug AS band_slug
   FROM (public.product p
     JOIN public.age_band b ON (((p.age_min_months <= b.max_months) AND (p.age_max_months >= b.min_months))));

--
-- Name: product_impression_day; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_impression_day (
    day date NOT NULL,
    product_id uuid NOT NULL,
    shown integer DEFAULT 0 NOT NULL
);

--
-- Name: product_interest; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_interest (
    product_id uuid NOT NULL,
    interest_slug text NOT NULL
);

--
-- Name: product_occasion; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_occasion (
    product_id uuid NOT NULL,
    occasion_slug text NOT NULL
);

--
-- Name: product_status_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_status_log (
    id bigint NOT NULL,
    product_id uuid NOT NULL,
    from_status public.product_status,
    to_status public.product_status NOT NULL,
    actor_id uuid,
    at timestamp with time zone DEFAULT now() NOT NULL,
    skipped_reason text,
    reason text
);

--
-- Name: product_status_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.product_status_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: product_status_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.product_status_log_id_seq OWNED BY public.product_status_log.id;

--
-- Name: product_visible; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.product_visible AS
 SELECT id,
    brand_id,
    source_url,
    name,
    price_paise,
    price_as_of,
    photo_asset_id,
    category_slug,
    age_min_months,
    age_max_months,
    material,
    pieces,
    availability_note,
    cleaning,
    short_description,
    giftable,
    curator_boost,
    personalisation_note,
    sponsored_until,
    status,
    last_checked_at,
    suspended_reason,
    synthetic,
    legacy_ref,
    created_at,
    asserted_claims
   FROM public.product_visible_at(now()) product_visible_at(id, brand_id, source_url, name, price_paise, price_as_of, photo_asset_id, category_slug, age_min_months, age_max_months, material, pieces, availability_note, cleaning, short_description, giftable, curator_boost, personalisation_note, sponsored_until, status, last_checked_at, suspended_reason, synthetic, legacy_ref, created_at, asserted_claims);

--
-- Name: purchase_route; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.purchase_route (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    url text NOT NULL,
    kind public.route_kind NOT NULL,
    disclosure_text text NOT NULL,
    terms jsonb DEFAULT '{}'::jsonb NOT NULL,
    status public.route_status DEFAULT 'active'::public.route_status NOT NULL,
    CONSTRAINT purchase_route_url_check CHECK ((url ~ '^https?://'::text))
);

--
-- Name: reason_line; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reason_line (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    tag public.reason_tag NOT NULL,
    interest_slug text,
    text text NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    CONSTRAINT reason_line_check CHECK (((tag <> 'interest'::public.reason_tag) OR (interest_slug IS NOT NULL)))
);

--
-- Name: saved_item; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.saved_item (
    user_id uuid NOT NULL,
    product_id uuid NOT NULL,
    saved_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: scrape_diff; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scrape_diff (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    field public.diff_field NOT NULL,
    old_value text NOT NULL,
    new_value text NOT NULL,
    status public.diff_status DEFAULT 'pending'::public.diff_status NOT NULL,
    decided_by uuid,
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: scrape_fixture; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scrape_fixture (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    brand_id uuid NOT NULL,
    path text NOT NULL,
    captured_on date NOT NULL,
    required_fields text[] DEFAULT '{name,price,currency,image}'::text[] NOT NULL,
    expected_json jsonb NOT NULL
);

--
-- Name: scrape_run; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scrape_run (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    brand_id uuid,
    product_id uuid,
    kind text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    fields_found text[],
    error text,
    CONSTRAINT scrape_run_kind_check CHECK ((kind = ANY (ARRAY['refresh'::text, 'single'::text, 'csv'::text])))
);

--
-- Name: scrape_site; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scrape_site (
    brand_id uuid NOT NULL,
    adapter public.platform_type NOT NULL,
    fetch_limits jsonb DEFAULT '{"rps": 1, "max_bytes": 2000000, "timeout_s": 10}'::jsonb NOT NULL,
    refresh_interval interval DEFAULT '7 days'::interval NOT NULL,
    enabled boolean DEFAULT true NOT NULL
);

--
-- Name: scrape_snapshot; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scrape_snapshot (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid,
    source_url text NOT NULL,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    parsed jsonb NOT NULL,
    content_hash text NOT NULL
);

--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    id text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    turn_count integer DEFAULT 0 NOT NULL,
    ip_hash text,
    device_hash text
);

--
-- Name: spend_alert; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.spend_alert (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scope text NOT NULL,
    period text NOT NULL,
    pct smallint NOT NULL,
    spent_paise bigint NOT NULL,
    cap_paise bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT spend_alert_pct_check CHECK ((pct = ANY (ARRAY[50, 80, 100]))),
    CONSTRAINT spend_alert_scope_check CHECK ((scope = ANY (ARRAY['day'::text, 'month'::text])))
);

--
-- Name: staff_allowlist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_allowlist (
    email_lower text NOT NULL,
    role public.user_role NOT NULL,
    added_by uuid,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT staff_allowlist_email_lower_check CHECK (((email_lower = lower(email_lower)) AND (email_lower ~~ '%_@_%'::text))),
    CONSTRAINT staff_allowlist_role_check CHECK ((role <> 'parent'::public.user_role))
);

--
-- Name: staff_session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_session (
    id bytea NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT staff_session_check CHECK ((expires_at > created_at)),
    CONSTRAINT staff_session_id_check CHECK ((octet_length(id) = 32))
);

--
-- Name: wishlist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wishlist (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    share_code text NOT NULL,
    title text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT wishlist_title_check CHECK ((title = ANY (ARRAY['Birthday list'::text, 'Festival list'::text, 'Wishlist'::text])))
);

--
-- Name: wishlist_item; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wishlist_item (
    wishlist_id uuid NOT NULL,
    product_id uuid NOT NULL,
    bought_at timestamp with time zone
);

--
-- Name: audit_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log ALTER COLUMN id SET DEFAULT nextval('public.audit_log_id_seq'::regclass);

--
-- Name: cdn_purge_outbox id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cdn_purge_outbox ALTER COLUMN id SET DEFAULT nextval('public.cdn_purge_outbox_id_seq'::regclass);

--
-- Name: product_status_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_status_log ALTER COLUMN id SET DEFAULT nextval('public.product_status_log_id_seq'::regclass);

--
-- Name: age_band age_band_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.age_band
    ADD CONSTRAINT age_band_pkey PRIMARY KEY (slug);

--
-- Name: age_band age_band_sort_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.age_band
    ADD CONSTRAINT age_band_sort_key UNIQUE (sort);

--
-- Name: app_user app_user_google_sub_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_user
    ADD CONSTRAINT app_user_google_sub_key UNIQUE (google_sub);

--
-- Name: app_user app_user_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_user
    ADD CONSTRAINT app_user_pkey PRIMARY KEY (id);

--
-- Name: asset asset_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset
    ADD CONSTRAINT asset_pkey PRIMARY KEY (id);

--
-- Name: asset asset_storage_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset
    ADD CONSTRAINT asset_storage_key_key UNIQUE (storage_key);

--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);

--
-- Name: brand_authorisation brand_authorisation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_authorisation
    ADD CONSTRAINT brand_authorisation_pkey PRIMARY KEY (id);

--
-- Name: brand brand_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand
    ADD CONSTRAINT brand_pkey PRIMARY KEY (id);

--
-- Name: brand_sales_report brand_sales_report_brand_id_order_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_sales_report
    ADD CONSTRAINT brand_sales_report_brand_id_order_ref_key UNIQUE (brand_id, order_ref);

--
-- Name: brand_sales_report brand_sales_report_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_sales_report
    ADD CONSTRAINT brand_sales_report_pkey PRIMARY KEY (id);

--
-- Name: budget_cap budget_cap_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.budget_cap
    ADD CONSTRAINT budget_cap_pkey PRIMARY KEY (cap_inr);

--
-- Name: catalogue_state catalogue_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalogue_state
    ADD CONSTRAINT catalogue_state_pkey PRIMARY KEY (singleton);

--
-- Name: category category_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category
    ADD CONSTRAINT category_pkey PRIMARY KEY (slug);

--
-- Name: cdn_purge_outbox cdn_purge_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cdn_purge_outbox
    ADD CONSTRAINT cdn_purge_outbox_pkey PRIMARY KEY (id);

--
-- Name: chat chat_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat
    ADD CONSTRAINT chat_pkey PRIMARY KEY (id);

--
-- Name: child_profile_interest child_profile_interest_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile_interest
    ADD CONSTRAINT child_profile_interest_pkey PRIMARY KEY (child_profile_id, interest_slug);

--
-- Name: child_profile child_profile_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile
    ADD CONSTRAINT child_profile_pkey PRIMARY KEY (id);

--
-- Name: child_profile child_profile_user_id_label_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile
    ADD CONSTRAINT child_profile_user_id_label_key UNIQUE (user_id, label);

--
-- Name: consent_record consent_record_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consent_record
    ADD CONSTRAINT consent_record_pkey PRIMARY KEY (id);

--
-- Name: deletion_request deletion_request_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deletion_request
    ADD CONSTRAINT deletion_request_pkey PRIMARY KEY (id);

--
-- Name: deployment_env deployment_env_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deployment_env
    ADD CONSTRAINT deployment_env_pkey PRIMARY KEY (singleton);

--
-- Name: editorial_profile editorial_profile_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_profile
    ADD CONSTRAINT editorial_profile_pkey PRIMARY KEY (id);

--
-- Name: editorial_profile editorial_profile_product_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_profile
    ADD CONSTRAINT editorial_profile_product_id_version_key UNIQUE (product_id, version);

--
-- Name: evidence evidence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_pkey PRIMARY KEY (id);

--
-- Name: feature_flag feature_flag_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feature_flag
    ADD CONSTRAINT feature_flag_pkey PRIMARY KEY (key);

--
-- Name: guest_device_day guest_device_day_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_device_day
    ADD CONSTRAINT guest_device_day_pkey PRIMARY KEY (device_hash, day);

--
-- Name: history_entry history_entry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.history_entry
    ADD CONSTRAINT history_entry_pkey PRIMARY KEY (id);

--
-- Name: import_run import_run_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_run
    ADD CONSTRAINT import_run_pkey PRIMARY KEY (id);

--
-- Name: interest_tag interest_tag_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.interest_tag
    ADD CONSTRAINT interest_tag_pkey PRIMARY KEY (slug);

--
-- Name: llm_usage llm_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_usage
    ADD CONSTRAINT llm_usage_pkey PRIMARY KEY (day);

--
-- Name: metrics_daily_rollup metrics_daily_rollup_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.metrics_daily_rollup
    ADD CONSTRAINT metrics_daily_rollup_pkey PRIMARY KEY (day);

--
-- Name: occasion occasion_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.occasion
    ADD CONSTRAINT occasion_pkey PRIMARY KEY (slug);

--
-- Name: ops_setting ops_setting_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ops_setting
    ADD CONSTRAINT ops_setting_pkey PRIMARY KEY (singleton);

--
-- Name: product_impression_day product_impression_day_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_impression_day
    ADD CONSTRAINT product_impression_day_pkey PRIMARY KEY (day, product_id);

--
-- Name: product_interest product_interest_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_interest
    ADD CONSTRAINT product_interest_pkey PRIMARY KEY (product_id, interest_slug);

--
-- Name: product product_legacy_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product
    ADD CONSTRAINT product_legacy_ref_key UNIQUE (legacy_ref);

--
-- Name: product_occasion product_occasion_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_occasion
    ADD CONSTRAINT product_occasion_pkey PRIMARY KEY (product_id, occasion_slug);

--
-- Name: product product_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product
    ADD CONSTRAINT product_pkey PRIMARY KEY (id);

--
-- Name: product product_source_url_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product
    ADD CONSTRAINT product_source_url_key UNIQUE (source_url);

--
-- Name: product_status_log product_status_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_status_log
    ADD CONSTRAINT product_status_log_pkey PRIMARY KEY (id);

--
-- Name: purchase_route purchase_route_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_route
    ADD CONSTRAINT purchase_route_pkey PRIMARY KEY (id);

--
-- Name: reason_line reason_line_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reason_line
    ADD CONSTRAINT reason_line_pkey PRIMARY KEY (id);

--
-- Name: redirect_event redirect_event_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.redirect_event
    ADD CONSTRAINT redirect_event_pkey PRIMARY KEY (id);

--
-- Name: saved_item saved_item_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_item
    ADD CONSTRAINT saved_item_pkey PRIMARY KEY (user_id, product_id);

--
-- Name: scrape_diff scrape_diff_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_diff
    ADD CONSTRAINT scrape_diff_pkey PRIMARY KEY (id);

--
-- Name: scrape_fixture scrape_fixture_brand_id_path_captured_on_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_fixture
    ADD CONSTRAINT scrape_fixture_brand_id_path_captured_on_key UNIQUE (brand_id, path, captured_on);

--
-- Name: scrape_fixture scrape_fixture_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_fixture
    ADD CONSTRAINT scrape_fixture_pkey PRIMARY KEY (id);

--
-- Name: scrape_run scrape_run_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_run
    ADD CONSTRAINT scrape_run_pkey PRIMARY KEY (id);

--
-- Name: scrape_site scrape_site_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_site
    ADD CONSTRAINT scrape_site_pkey PRIMARY KEY (brand_id);

--
-- Name: scrape_snapshot scrape_snapshot_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_snapshot
    ADD CONSTRAINT scrape_snapshot_pkey PRIMARY KEY (id);

--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (id);

--
-- Name: spend_alert spend_alert_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spend_alert
    ADD CONSTRAINT spend_alert_pkey PRIMARY KEY (id);

--
-- Name: spend_alert spend_alert_scope_period_pct_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spend_alert
    ADD CONSTRAINT spend_alert_scope_period_pct_key UNIQUE (scope, period, pct);

--
-- Name: staff_allowlist staff_allowlist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_allowlist
    ADD CONSTRAINT staff_allowlist_pkey PRIMARY KEY (email_lower);

--
-- Name: staff_session staff_session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_session
    ADD CONSTRAINT staff_session_pkey PRIMARY KEY (id);

--
-- Name: wishlist_item wishlist_item_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wishlist_item
    ADD CONSTRAINT wishlist_item_pkey PRIMARY KEY (wishlist_id, product_id);

--
-- Name: wishlist wishlist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wishlist
    ADD CONSTRAINT wishlist_pkey PRIMARY KEY (id);

--
-- Name: wishlist wishlist_share_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wishlist
    ADD CONSTRAINT wishlist_share_code_key UNIQUE (share_code);

--
-- Name: audit_by_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_by_entity ON public.audit_log USING btree (entity, entity_id, at DESC);

--
-- Name: audit_by_txid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_by_txid ON public.audit_log USING btree (txid, action);

--
-- Name: brand_authorisation_current; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX brand_authorisation_current ON public.brand_authorisation USING btree (brand_id, expires_on);

--
-- Name: cdn_purge_outbox_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cdn_purge_outbox_at ON public.cdn_purge_outbox USING btree (at);

--
-- Name: chat_started; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_started ON public.chat USING btree (started_at);

--
-- Name: diff_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX diff_pending ON public.scrape_diff USING btree (status) WHERE (status = 'pending'::public.diff_status);

--
-- Name: evidence_by_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX evidence_by_product ON public.evidence USING btree (product_id, claim_type);

--
-- Name: history_by_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX history_by_user ON public.history_entry USING btree (user_id, at DESC);

--
-- Name: import_run_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX import_run_recent ON public.import_run USING btree (created_at DESC);

--
-- Name: one_active_route_per_product; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX one_active_route_per_product ON public.purchase_route USING btree (product_id) WHERE (status = 'active'::public.route_status);

--
-- Name: product_brand_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX product_brand_idx ON public.product USING btree (brand_id);

--
-- Name: product_interest_by_tag; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX product_interest_by_tag ON public.product_interest USING btree (interest_slug, product_id);

--
-- Name: product_search_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX product_search_idx ON public.product USING btree (category_slug, age_min_months, age_max_months, price_paise) WHERE (status = 'published'::public.product_status);

--
-- Name: product_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX product_status_idx ON public.product USING btree (status);

--
-- Name: product_status_log_by_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX product_status_log_by_product ON public.product_status_log USING btree (product_id, at DESC);

--
-- Name: reason_line_by_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reason_line_by_product ON public.reason_line USING btree (product_id) WHERE (approved_at IS NOT NULL);

--
-- Name: redirect_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX redirect_by_chat ON public.redirect_event USING btree (chat_id);

--
-- Name: redirect_by_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX redirect_by_day ON public.redirect_event USING btree (at);

--
-- Name: redirect_by_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX redirect_by_product ON public.redirect_event USING btree (product_id);

--
-- Name: redirect_by_session_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX redirect_by_session_product ON public.redirect_event USING btree (session_id, product_id, at);

--
-- Name: sales_by_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sales_by_product ON public.brand_sales_report USING btree (product_id);

--
-- Name: session_started; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_started ON public.session USING btree (started_at);

--
-- Name: snapshot_by_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX snapshot_by_product ON public.scrape_snapshot USING btree (product_id, fetched_at DESC);

--
-- Name: staff_session_live_by_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX staff_session_live_by_user ON public.staff_session USING btree (user_id) WHERE (revoked_at IS NULL);

--
-- Name: asset asset_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER asset_bump AFTER INSERT OR DELETE OR UPDATE ON public.asset FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: audit_log audit_log_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON public.audit_log FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_append_only();

--
-- Name: audit_log audit_log_no_update_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_log_no_update_delete BEFORE DELETE OR UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.audit_log_append_only();

--
-- Name: brand_authorisation brand_authorisation_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER brand_authorisation_bump AFTER INSERT OR DELETE OR UPDATE ON public.brand_authorisation FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: brand brand_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER brand_bump AFTER INSERT OR DELETE OR UPDATE ON public.brand FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: brand brand_no_synthetic; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER brand_no_synthetic BEFORE INSERT OR UPDATE ON public.brand FOR EACH ROW EXECUTE FUNCTION public.reject_synthetic_in_production();

--
-- Name: child_profile child_profile_consent; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER child_profile_consent BEFORE INSERT OR UPDATE OF user_id, consent_id ON public.child_profile FOR EACH ROW EXECUTE FUNCTION public.child_profile_consent_check();

--
-- Name: child_profile child_profile_flag; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER child_profile_flag BEFORE INSERT ON public.child_profile FOR EACH ROW EXECUTE FUNCTION public.child_profiles_enabled_check();

--
-- Name: consent_record consent_withdrawal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER consent_withdrawal AFTER UPDATE OF withdrawn_at ON public.consent_record FOR EACH ROW EXECUTE FUNCTION public.consent_withdrawn_delete_profiles();

--
-- Name: deployment_env deployment_env_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER deployment_env_no_truncate BEFORE TRUNCATE ON public.deployment_env FOR EACH STATEMENT EXECUTE FUNCTION public.deployment_env_is_fixed();

--
-- Name: deployment_env deployment_env_no_update_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER deployment_env_no_update_delete BEFORE DELETE OR UPDATE ON public.deployment_env FOR EACH ROW EXECUTE FUNCTION public.deployment_env_is_fixed();

--
-- Name: editorial_profile editorial_profile_asserted_claims; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER editorial_profile_asserted_claims AFTER INSERT OR DELETE OR UPDATE ON public.editorial_profile FOR EACH ROW EXECUTE FUNCTION public.profile_refresh_asserted_claims();

--
-- Name: editorial_profile editorial_profile_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER editorial_profile_bump AFTER INSERT OR DELETE OR UPDATE ON public.editorial_profile FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: editorial_profile editorial_profile_purge; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER editorial_profile_purge AFTER INSERT OR DELETE OR UPDATE ON public.editorial_profile FOR EACH ROW EXECUTE FUNCTION public.enqueue_child_purge('profile');

--
-- Name: evidence evidence_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER evidence_bump AFTER INSERT OR DELETE OR UPDATE ON public.evidence FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: evidence evidence_purge; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER evidence_purge AFTER INSERT OR DELETE OR UPDATE ON public.evidence FOR EACH ROW EXECUTE FUNCTION public.enqueue_child_purge('evidence');

--
-- Name: ops_setting ops_setting_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ops_setting_bump AFTER INSERT OR DELETE OR UPDATE ON public.ops_setting FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: product product_asserted_claims; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER product_asserted_claims BEFORE INSERT OR UPDATE ON public.product FOR EACH ROW EXECUTE FUNCTION public.product_set_asserted_claims();

--
-- Name: product product_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER product_bump AFTER INSERT OR DELETE OR UPDATE ON public.product FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: product_interest product_interest_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER product_interest_bump AFTER INSERT OR DELETE OR UPDATE ON public.product_interest FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: product product_no_synthetic; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER product_no_synthetic BEFORE INSERT OR UPDATE ON public.product FOR EACH ROW EXECUTE FUNCTION public.reject_synthetic_in_production();

--
-- Name: product_occasion product_occasion_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER product_occasion_bump AFTER INSERT OR DELETE OR UPDATE ON public.product_occasion FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: product product_publish_gate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER product_publish_gate AFTER INSERT OR UPDATE OF status ON public.product FOR EACH ROW EXECUTE FUNCTION public.enforce_publish_gate();

--
-- Name: product product_purge; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER product_purge AFTER INSERT OR DELETE OR UPDATE ON public.product FOR EACH ROW EXECUTE FUNCTION public.enqueue_product_purge();

--
-- Name: reason_line reason_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER reason_bump AFTER INSERT OR DELETE OR UPDATE ON public.reason_line FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: reason_line reason_line_purge; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER reason_line_purge AFTER INSERT OR DELETE OR UPDATE ON public.reason_line FOR EACH ROW EXECUTE FUNCTION public.enqueue_child_purge('reasons');

--
-- Name: purchase_route route_bump; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER route_bump AFTER INSERT OR DELETE OR UPDATE ON public.purchase_route FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_version();

--
-- Name: purchase_route route_purge; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER route_purge AFTER INSERT OR DELETE OR UPDATE ON public.purchase_route FOR EACH ROW EXECUTE FUNCTION public.enqueue_child_purge('route');

--
-- Name: asset asset_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset
    ADD CONSTRAINT asset_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.app_user(id);

--
-- Name: audit_log audit_log_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.app_user(id);

--
-- Name: brand_authorisation brand_authorisation_brand_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_authorisation
    ADD CONSTRAINT brand_authorisation_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES public.brand(id) ON DELETE CASCADE;

--
-- Name: brand_authorisation brand_authorisation_document_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_authorisation
    ADD CONSTRAINT brand_authorisation_document_asset_id_fkey FOREIGN KEY (document_asset_id) REFERENCES public.asset(id);

--
-- Name: brand_authorisation brand_authorisation_recorded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_authorisation
    ADD CONSTRAINT brand_authorisation_recorded_by_fkey FOREIGN KEY (recorded_by) REFERENCES public.app_user(id);

--
-- Name: brand_sales_report brand_sales_report_brand_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_sales_report
    ADD CONSTRAINT brand_sales_report_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES public.brand(id);

--
-- Name: brand_sales_report brand_sales_report_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.brand_sales_report
    ADD CONSTRAINT brand_sales_report_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id);

--
-- Name: category category_parent_slug_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category
    ADD CONSTRAINT category_parent_slug_fkey FOREIGN KEY (parent_slug) REFERENCES public.category(slug);

--
-- Name: chat chat_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat
    ADD CONSTRAINT chat_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.session(id) ON DELETE SET NULL;

--
-- Name: child_profile child_profile_age_band_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile
    ADD CONSTRAINT child_profile_age_band_fkey FOREIGN KEY (age_band) REFERENCES public.age_band(slug);

--
-- Name: child_profile child_profile_consent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile
    ADD CONSTRAINT child_profile_consent_id_fkey FOREIGN KEY (consent_id) REFERENCES public.consent_record(id);

--
-- Name: child_profile_interest child_profile_interest_child_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile_interest
    ADD CONSTRAINT child_profile_interest_child_profile_id_fkey FOREIGN KEY (child_profile_id) REFERENCES public.child_profile(id) ON DELETE CASCADE;

--
-- Name: child_profile_interest child_profile_interest_interest_slug_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile_interest
    ADD CONSTRAINT child_profile_interest_interest_slug_fkey FOREIGN KEY (interest_slug) REFERENCES public.interest_tag(slug);

--
-- Name: child_profile child_profile_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_profile
    ADD CONSTRAINT child_profile_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_user(id) ON DELETE CASCADE;

--
-- Name: consent_record consent_record_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consent_record
    ADD CONSTRAINT consent_record_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_user(id) ON DELETE CASCADE;

--
-- Name: editorial_profile editorial_profile_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_profile
    ADD CONSTRAINT editorial_profile_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.app_user(id);

--
-- Name: editorial_profile editorial_profile_best_for_band_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_profile
    ADD CONSTRAINT editorial_profile_best_for_band_fkey FOREIGN KEY (best_for_band) REFERENCES public.age_band(slug);

--
-- Name: editorial_profile editorial_profile_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_profile
    ADD CONSTRAINT editorial_profile_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: evidence evidence_approver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_approver_id_fkey FOREIGN KEY (approver_id) REFERENCES public.app_user(id);

--
-- Name: evidence evidence_document_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_document_asset_id_fkey FOREIGN KEY (document_asset_id) REFERENCES public.asset(id);

--
-- Name: evidence evidence_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: history_entry history_entry_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.history_entry
    ADD CONSTRAINT history_entry_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_user(id) ON DELETE CASCADE;

--
-- Name: import_run import_run_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_run
    ADD CONSTRAINT import_run_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.app_user(id);

--
-- Name: product product_brand_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product
    ADD CONSTRAINT product_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES public.brand(id);

--
-- Name: product product_category_slug_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product
    ADD CONSTRAINT product_category_slug_fkey FOREIGN KEY (category_slug) REFERENCES public.category(slug);

--
-- Name: product_impression_day product_impression_day_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_impression_day
    ADD CONSTRAINT product_impression_day_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: product_interest product_interest_interest_slug_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_interest
    ADD CONSTRAINT product_interest_interest_slug_fkey FOREIGN KEY (interest_slug) REFERENCES public.interest_tag(slug);

--
-- Name: product_interest product_interest_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_interest
    ADD CONSTRAINT product_interest_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: product_occasion product_occasion_occasion_slug_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_occasion
    ADD CONSTRAINT product_occasion_occasion_slug_fkey FOREIGN KEY (occasion_slug) REFERENCES public.occasion(slug);

--
-- Name: product_occasion product_occasion_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_occasion
    ADD CONSTRAINT product_occasion_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: product product_photo_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product
    ADD CONSTRAINT product_photo_asset_id_fkey FOREIGN KEY (photo_asset_id) REFERENCES public.asset(id);

--
-- Name: product_status_log product_status_log_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_status_log
    ADD CONSTRAINT product_status_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.app_user(id);

--
-- Name: product_status_log product_status_log_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_status_log
    ADD CONSTRAINT product_status_log_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: purchase_route purchase_route_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_route
    ADD CONSTRAINT purchase_route_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: reason_line reason_line_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reason_line
    ADD CONSTRAINT reason_line_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.app_user(id);

--
-- Name: reason_line reason_line_interest_slug_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reason_line
    ADD CONSTRAINT reason_line_interest_slug_fkey FOREIGN KEY (interest_slug) REFERENCES public.interest_tag(slug);

--
-- Name: reason_line reason_line_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reason_line
    ADD CONSTRAINT reason_line_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: redirect_event redirect_event_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.redirect_event
    ADD CONSTRAINT redirect_event_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat(id) ON DELETE SET NULL;

--
-- Name: redirect_event redirect_event_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.redirect_event
    ADD CONSTRAINT redirect_event_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id);

--
-- Name: redirect_event redirect_event_purchase_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.redirect_event
    ADD CONSTRAINT redirect_event_purchase_route_id_fkey FOREIGN KEY (purchase_route_id) REFERENCES public.purchase_route(id);

--
-- Name: redirect_event redirect_event_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.redirect_event
    ADD CONSTRAINT redirect_event_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.session(id) ON DELETE SET NULL;

--
-- Name: saved_item saved_item_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_item
    ADD CONSTRAINT saved_item_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: saved_item saved_item_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_item
    ADD CONSTRAINT saved_item_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_user(id) ON DELETE CASCADE;

--
-- Name: scrape_diff scrape_diff_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_diff
    ADD CONSTRAINT scrape_diff_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.app_user(id);

--
-- Name: scrape_diff scrape_diff_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_diff
    ADD CONSTRAINT scrape_diff_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: scrape_fixture scrape_fixture_brand_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_fixture
    ADD CONSTRAINT scrape_fixture_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES public.brand(id) ON DELETE CASCADE;

--
-- Name: scrape_run scrape_run_brand_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_run
    ADD CONSTRAINT scrape_run_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES public.brand(id) ON DELETE SET NULL;

--
-- Name: scrape_run scrape_run_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_run
    ADD CONSTRAINT scrape_run_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE SET NULL;

--
-- Name: scrape_site scrape_site_brand_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_site
    ADD CONSTRAINT scrape_site_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES public.brand(id) ON DELETE CASCADE;

--
-- Name: scrape_snapshot scrape_snapshot_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scrape_snapshot
    ADD CONSTRAINT scrape_snapshot_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: staff_allowlist staff_allowlist_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_allowlist
    ADD CONSTRAINT staff_allowlist_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.app_user(id);

--
-- Name: staff_session staff_session_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_session
    ADD CONSTRAINT staff_session_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_user(id) ON DELETE CASCADE;

--
-- Name: wishlist_item wishlist_item_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wishlist_item
    ADD CONSTRAINT wishlist_item_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.product(id) ON DELETE CASCADE;

--
-- Name: wishlist_item wishlist_item_wishlist_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wishlist_item
    ADD CONSTRAINT wishlist_item_wishlist_id_fkey FOREIGN KEY (wishlist_id) REFERENCES public.wishlist(id) ON DELETE CASCADE;

--
-- Name: wishlist wishlist_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wishlist
    ADD CONSTRAINT wishlist_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_user(id) ON DELETE CASCADE;

--
-- PostgreSQL database dump complete
--
