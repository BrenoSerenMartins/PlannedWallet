CREATE OR REPLACE FUNCTION wallet.require_protected_financial_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wallet AS $$
BEGIN
  IF to_jsonb(NEW)->TG_ARGV[0]='null'::jsonb AND EXISTS (
    SELECT 1 FROM wallet.workspaces w WHERE w.id=NEW.workspace_id AND w.encrypt_financial_writes
  ) THEN
    RAISE EXCEPTION 'Financial payload must be encrypted for this workspace' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER protect_commitment_amount
BEFORE INSERT OR UPDATE OF amount_minor, amount_ciphertext ON wallet.commitment_schedules
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amount_ciphertext');

CREATE TRIGGER protect_commitment_snapshot
BEFORE INSERT OR UPDATE OF snapshot, snapshot_ciphertext ON wallet.commitment_occurrences
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('snapshot_ciphertext');

CREATE TRIGGER protect_planning_opening_amount
BEFORE INSERT OR UPDATE OF amount_minor, amount_ciphertext ON wallet.planning_opening_overrides
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amount_ciphertext');

ALTER TABLE wallet.monthly_plans DROP COLUMN amounts_encrypted;

CREATE TRIGGER protect_monthly_plan_line_amount
BEFORE INSERT OR UPDATE OF amount_minor, amount_ciphertext ON wallet.monthly_plan_lines
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amount_ciphertext');

CREATE TRIGGER protect_monthly_plan_contribution
BEFORE INSERT OR UPDATE OF contribution_minor, contribution_ciphertext ON wallet.monthly_plans
FOR EACH ROW WHEN (NEW.contribution_minor IS NOT NULL OR NEW.contribution_ciphertext IS NOT NULL)
EXECUTE FUNCTION wallet.require_protected_financial_write('contribution_ciphertext');
