-- Up Migration
-- Fixed state machines and small closed sets (schema.sql section 0).
CREATE TYPE platform_type   AS ENUM ('shopify', 'schema_org', 'csv', 'custom');
CREATE TYPE product_status  AS ENUM ('discovered', 'screened', 'selected', 'evidence_check',
                                     'expert_review', 'commercial_onboarding', 'published', 'suspended');
CREATE TYPE claim_type      AS ENUM ('safety_cert', 'material', 'age_suitability', 'developmental');
CREATE TYPE evidence_status AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE profile_state   AS ENUM ('draft', 'approved');
CREATE TYPE reason_tag      AS ENUM ('gift', 'age_fit', 'budget', 'skill', 'interest');
CREATE TYPE route_kind      AS ENUM ('affiliate', 'referral', 'direct', 'none');
CREATE TYPE route_status    AS ENUM ('active', 'inactive');
CREATE TYPE diff_field      AS ENUM ('price', 'availability');
CREATE TYPE diff_status     AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE recipient_kind  AS ENUM ('own', 'gift');
CREATE TYPE user_role       AS ENUM ('parent', 'curator', 'approver', 'owner');

-- Down Migration
DROP TYPE user_role;
DROP TYPE recipient_kind;
DROP TYPE diff_status;
DROP TYPE diff_field;
DROP TYPE route_status;
DROP TYPE route_kind;
DROP TYPE reason_tag;
DROP TYPE profile_state;
DROP TYPE evidence_status;
DROP TYPE claim_type;
DROP TYPE product_status;
DROP TYPE platform_type;
