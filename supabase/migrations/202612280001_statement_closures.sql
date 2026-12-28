ALTER TABLE wallet.transactions
  ADD COLUMN statement_lock_id uuid REFERENCES wallet.import_batches(id) ON DELETE SET NULL,
  ADD COLUMN annulled_by_statement_id uuid REFERENCES wallet.import_batches(id) ON DELETE SET NULL;
ALTER TABLE wallet.import_batches ADD COLUMN closed_month date;
CREATE UNIQUE INDEX statement_closed_month ON wallet.import_batches(account_id,closed_month) WHERE closed_month IS NOT NULL;
CREATE INDEX statement_annulments ON wallet.transactions(annulled_by_statement_id) WHERE annulled_by_statement_id IS NOT NULL;

CREATE FUNCTION wallet.guard_statement_month() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.statement_lock_id IS NOT NULL AND
     (NEW.transaction_date,NEW.account_id,NEW.reversed_at) IS DISTINCT FROM
     (OLD.transaction_date,OLD.account_id,OLD.reversed_at) AND NEW.statement_lock_id IS NOT NULL THEN
    RAISE EXCEPTION 'Movimento protegido pelo extrato mensal.';
  END IF;
  IF NEW.reversed_at IS NULL AND NEW.statement_lock_id IS NULL AND
     (TG_OP='INSERT' OR OLD.transaction_date IS DISTINCT FROM NEW.transaction_date OR
      OLD.account_id IS DISTINCT FROM NEW.account_id OR OLD.reversed_at IS NOT NULL) THEN
    PERFORM 1 FROM wallet.financial_accounts WHERE id=NEW.account_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM wallet.import_batches WHERE account_id=NEW.account_id AND
        closed_month=date_trunc('month',NEW.transaction_date)::date) THEN
      RAISE EXCEPTION 'Mês fechado por extrato. Reabra o mês em Importações.';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_statement_month BEFORE INSERT OR UPDATE OF transaction_date,account_id,reversed_at
ON wallet.transactions FOR EACH ROW EXECUTE FUNCTION wallet.guard_statement_month();
