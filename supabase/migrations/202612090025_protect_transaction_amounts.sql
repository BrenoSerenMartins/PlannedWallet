ALTER TABLE wallet.transactions
  ADD COLUMN amount_ciphertext jsonb,
  DROP CONSTRAINT transaction_financial_representation,
  ADD CONSTRAINT transaction_financial_representation CHECK (
    (financial_ciphertext IS NULL
      AND ((amount_minor IS NULL) = (amount_ciphertext IS NOT NULL))
      AND ((description IS NULL) = (description_ciphertext IS NOT NULL)))
    OR (financial_ciphertext IS NOT NULL AND reversed_at IS NOT NULL
      AND amount_minor IS NULL AND amount_ciphertext IS NULL
      AND description IS NULL AND description_ciphertext IS NULL
      AND balance_adjustment IS NULL AND merchant IS NULL AND counterparty IS NULL)
  );

CREATE TRIGGER protect_transaction_amount
BEFORE INSERT OR UPDATE OF amount_minor,amount_ciphertext ON wallet.transactions
FOR EACH ROW WHEN (NEW.financial_ciphertext IS NULL)
EXECUTE FUNCTION wallet.require_protected_financial_write('amount_ciphertext');

CREATE OR REPLACE FUNCTION wallet.transaction_action_state(t wallet.transactions) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'accountId',t.account_id,'categoryId',t.category_id,'transactionDate',t.transaction_date,
    'transactionType',t.transaction_type,'amountMinor',t.amount_minor::text,'amountCiphertext',t.amount_ciphertext,
    'updatedAt',t.updated_at,'reversedAt',t.reversed_at,'refundOfId',t.refund_of_id,
    'transferGroupId',t.transfer_group_id,'version',t.version
  );
$$;

-- Legacy plain writes retain SQL rollups. Ciphertext mutations that affect
-- those rollups are handled by the application in the same database transaction.
CREATE FUNCTION wallet.guard_transaction_amount_rollup() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF nullif(current_setting('wallet.transaction_action',true),'') IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP='DELETE' AND NOT EXISTS (
    SELECT 1 FROM wallet.workspaces WHERE id=OLD.workspace_id
  ) THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' AND ROW(OLD.account_id,OLD.workspace_id,OLD.user_id,OLD.category_id,
    OLD.transaction_date,OLD.transaction_type,OLD.amount_minor,OLD.amount_ciphertext,OLD.reversed_at)
    IS NOT DISTINCT FROM ROW(NEW.account_id,NEW.workspace_id,NEW.user_id,NEW.category_id,
    NEW.transaction_date,NEW.transaction_type,NEW.amount_minor,NEW.amount_ciphertext,NEW.reversed_at) THEN
    RETURN NULL;
  END IF;
  IF (TG_OP<>'INSERT' AND OLD.amount_ciphertext IS NOT NULL AND OLD.reversed_at IS NULL)
    OR (TG_OP<>'DELETE' AND NEW.amount_ciphertext IS NOT NULL AND NEW.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'Protected amount changes require a transaction action' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER guard_transaction_amount_rollup
AFTER INSERT OR UPDATE OR DELETE ON wallet.transactions
FOR EACH ROW EXECUTE FUNCTION wallet.guard_transaction_amount_rollup();

DROP TRIGGER maintain_ledger_daily_totals ON wallet.transactions;
CREATE TRIGGER maintain_ledger_daily_totals_insert
AFTER INSERT ON wallet.transactions FOR EACH ROW
WHEN (nullif(current_setting('wallet.transaction_action',true),'') IS NULL AND NEW.amount_ciphertext IS NULL)
EXECUTE FUNCTION wallet.maintain_ledger_daily_totals();

CREATE TRIGGER maintain_ledger_daily_totals_delete
AFTER DELETE ON wallet.transactions FOR EACH ROW
WHEN (nullif(current_setting('wallet.transaction_action',true),'') IS NULL AND OLD.amount_ciphertext IS NULL)
EXECUTE FUNCTION wallet.maintain_ledger_daily_totals();

CREATE TRIGGER maintain_ledger_daily_totals
AFTER UPDATE ON wallet.transactions
FOR EACH ROW
WHEN (nullif(current_setting('wallet.transaction_action',true),'') IS NULL
  AND OLD.amount_ciphertext IS NULL AND NEW.amount_ciphertext IS NULL)
EXECUTE FUNCTION wallet.maintain_ledger_daily_totals();

-- The new worker revisits spaces completed by a worker that predates this field.
ALTER TABLE wallet.financial_crypto_jobs ADD COLUMN transaction_amounts_migrated boolean NOT NULL DEFAULT false;
GRANT UPDATE (transaction_amounts_migrated) ON wallet.financial_crypto_jobs TO plannedwallet_runtime;

CREATE OR REPLACE FUNCTION wallet.pending_financial_crypto_scopes()
RETURNS TABLE(actor_id uuid, workspace_id uuid) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog SET row_security=off AS $$
  SELECT j.user_id,j.workspace_id
  FROM wallet.financial_crypto_jobs j
  JOIN wallet.workspaces w ON w.id=j.workspace_id AND w.user_id=j.user_id AND w.deleted_at IS NULL
  WHERE j.status IN ('queued','running')
    OR (j.status='completed' AND j.encrypted AND NOT j.transaction_amounts_migrated)
  ORDER BY j.updated_at,j.id LIMIT 20
$$;
