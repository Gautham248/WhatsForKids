-- Up Migration
-- Finding F33 (plan 9, M3): withdrawing consent deletes every child profile of that parent, in the same transaction,
-- in SQL, so no code path (admin screen, script, later API) can withdraw consent and leave profiles behind.
-- A child profile can also never be created or moved onto a withdrawn consent, or onto another parent's consent.
-- Re-consent is a new consent_record row; a withdrawal is never undone.
CREATE FUNCTION consent_withdrawn_delete_profiles() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.withdrawn_at IS NOT NULL AND NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at THEN
    RAISE EXCEPTION 'a consent withdrawal cannot be changed or undone; record new consent instead' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL THEN
    DELETE FROM child_profile WHERE user_id = NEW.user_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER consent_withdrawal AFTER UPDATE OF withdrawn_at ON consent_record
  FOR EACH ROW EXECUTE FUNCTION consent_withdrawn_delete_profiles();

CREATE FUNCTION child_profile_consent_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM consent_record c
                 WHERE c.id = NEW.consent_id AND c.user_id = NEW.user_id AND c.withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'a child profile needs current consent from the same parent' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER child_profile_consent BEFORE INSERT OR UPDATE OF user_id, consent_id ON child_profile
  FOR EACH ROW EXECUTE FUNCTION child_profile_consent_check();

-- Down Migration
DROP TRIGGER child_profile_consent ON child_profile;
DROP FUNCTION child_profile_consent_check();
DROP TRIGGER consent_withdrawal ON consent_record;
DROP FUNCTION consent_withdrawn_delete_profiles();
