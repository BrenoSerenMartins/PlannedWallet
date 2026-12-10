ALTER TABLE wallet.ledger_daily_totals
  ALTER COLUMN amount_minor DROP NOT NULL,
  ALTER COLUMN inflow_minor DROP NOT NULL,
  ALTER COLUMN outflow_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT ledger_daily_amounts_representation CHECK (
    (amount_minor IS NULL) = (amounts_ciphertext IS NOT NULL)
    AND (inflow_minor IS NULL) = (amounts_ciphertext IS NOT NULL)
    AND (outflow_minor IS NULL) = (amounts_ciphertext IS NOT NULL)
  );

CREATE INDEX ledger_daily_totals_encrypted_scope
  ON wallet.ledger_daily_totals (workspace_id, user_id)
  WHERE amounts_ciphertext IS NOT NULL;

CREATE TABLE wallet.daily_total_reseal_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  transaction_date date NOT NULL,
  account_id uuid NOT NULL,
  transaction_type text NOT NULL,
  category_id uuid,
  UNIQUE NULLS NOT DISTINCT (user_id, workspace_id, transaction_date, account_id, transaction_type, category_id)
);
ALTER TABLE wallet.daily_total_reseal_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.daily_total_reseal_queue FORCE ROW LEVEL SECURITY;
CREATE POLICY daily_total_reseal_scope ON wallet.daily_total_reseal_queue TO plannedwallet_runtime
  USING (user_id=wallet.current_user_id() AND workspace_id=wallet.current_workspace_id())
  WITH CHECK (user_id=wallet.current_user_id() AND workspace_id=wallet.current_workspace_id());
GRANT SELECT, INSERT, DELETE ON wallet.daily_total_reseal_queue TO plannedwallet_runtime;

CREATE FUNCTION wallet.require_daily_total_reseal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM wallet.daily_total_reseal_queue WHERE id=NEW.id) THEN
    RAISE EXCEPTION 'Daily total must be encrypted before commit';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER require_daily_total_reseal
AFTER INSERT ON wallet.daily_total_reseal_queue
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet.require_daily_total_reseal();

-- Temporary compatibility while active transactions still use the SQL rollup trigger.
-- Restore the existing totals before applying the normal OLD/NEW delta.
CREATE FUNCTION wallet.prepare_daily_total_write(
  owner_id uuid, space_id uuid, day date, account uuid, kind text, category uuid
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE encrypted boolean;
BEGIN
  SELECT d.amounts_ciphertext IS NOT NULL INTO encrypted FROM wallet.ledger_daily_totals d
  WHERE d.user_id=owner_id AND d.workspace_id=space_id AND d.transaction_date=day
    AND d.account_id=account AND d.transaction_type=kind
    AND d.category_id IS NOT DISTINCT FROM category
  FOR UPDATE;
  IF NOT coalesce(encrypted,false) THEN RETURN; END IF;

  INSERT INTO wallet.daily_total_reseal_queue (
    user_id,workspace_id,transaction_date,account_id,transaction_type,category_id
  ) VALUES (owner_id,space_id,day,account,kind,category)
  ON CONFLICT DO NOTHING;

  UPDATE wallet.ledger_daily_totals d SET amount_minor=prior.net,inflow_minor=prior.inflow,
    outflow_minor=prior.outflow,amounts_ciphertext=NULL
  FROM (
    SELECT coalesce(sum(t.amount_minor),0) AS net,
           coalesce(sum(greatest(t.amount_minor,0)),0) AS inflow,
           coalesce(sum(greatest(-t.amount_minor,0)),0) AS outflow
    FROM wallet.transactions t
    WHERE t.user_id=owner_id AND t.workspace_id=space_id AND t.transaction_date=day
      AND t.account_id=account AND t.transaction_type=kind
      AND t.category_id IS NOT DISTINCT FROM category AND t.reversed_at IS NULL
  ) prior
  WHERE d.user_id=owner_id AND d.workspace_id=space_id AND d.transaction_date=day
    AND d.account_id=account AND d.transaction_type=kind AND d.category_id IS NOT DISTINCT FROM category;
END;
$$;

CREATE FUNCTION wallet.prepare_daily_totals_on_transaction_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF ROW(OLD.transaction_date,OLD.account_id,OLD.transaction_type,OLD.category_id,OLD.amount_minor,OLD.reversed_at)
       IS NOT DISTINCT FROM
       ROW(NEW.transaction_date,NEW.account_id,NEW.transaction_type,NEW.category_id,NEW.amount_minor,NEW.reversed_at)
    THEN RETURN NEW; END IF;
  END IF;
  IF TG_OP<>'INSERT' AND OLD.reversed_at IS NULL THEN
    PERFORM wallet.prepare_daily_total_write(OLD.user_id,OLD.workspace_id,OLD.transaction_date,OLD.account_id,OLD.transaction_type,OLD.category_id);
  END IF;
  IF TG_OP<>'DELETE' AND NEW.reversed_at IS NULL THEN
    PERFORM wallet.prepare_daily_total_write(NEW.user_id,NEW.workspace_id,NEW.transaction_date,NEW.account_id,NEW.transaction_type,NEW.category_id);
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER prepare_daily_totals_on_transaction_write
BEFORE INSERT OR UPDATE OR DELETE ON wallet.transactions
FOR EACH ROW EXECUTE FUNCTION wallet.prepare_daily_totals_on_transaction_write();

CREATE VIEW wallet.ledger_daily_totals_read WITH (security_invoker=true) AS
SELECT user_id,workspace_id,transaction_date,account_id,transaction_type,category_id,
       amount_minor,inflow_minor,outflow_minor,entry_count
FROM wallet.ledger_daily_totals WHERE amounts_ciphertext IS NULL
UNION ALL
SELECT d.user_id,d.workspace_id,d.transaction_date,d.account_id,d.transaction_type,d.category_id,
       sums.amount_minor,sums.inflow_minor,sums.outflow_minor,d.entry_count
FROM wallet.ledger_daily_totals d
CROSS JOIN LATERAL (
  SELECT coalesce(sum(t.amount_minor),0) AS amount_minor,
         coalesce(sum(greatest(t.amount_minor,0)),0) AS inflow_minor,
         coalesce(sum(greatest(-t.amount_minor,0)),0) AS outflow_minor
  FROM wallet.transactions t
  WHERE t.user_id=d.user_id AND t.workspace_id=d.workspace_id
    AND t.transaction_date=d.transaction_date AND t.account_id=d.account_id
    AND t.transaction_type=d.transaction_type AND t.category_id IS NOT DISTINCT FROM d.category_id
    AND t.reversed_at IS NULL
) sums
WHERE d.amounts_ciphertext IS NOT NULL;

GRANT SELECT ON wallet.ledger_daily_totals_read TO plannedwallet_runtime;
