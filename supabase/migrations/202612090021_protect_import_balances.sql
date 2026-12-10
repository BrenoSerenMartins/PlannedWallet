ALTER TABLE wallet.import_batches DROP CONSTRAINT import_report_balances;
ALTER TABLE wallet.import_batches ADD COLUMN amounts_ciphertext jsonb;
ALTER TABLE wallet.import_batches ADD CONSTRAINT import_report_balances CHECK (
  (report_type='account_statement' AND
    ((opening_balance_minor IS NOT NULL AND closing_balance_minor IS NOT NULL AND amounts_ciphertext IS NULL)
      OR (opening_balance_minor IS NULL AND closing_balance_minor IS NULL AND amounts_ciphertext IS NOT NULL)))
  OR (report_type IN ('settlement','benefit_statement') AND opening_balance_minor IS NULL
      AND closing_balance_minor IS NULL AND amounts_ciphertext IS NULL)
);

CREATE TRIGGER protect_import_batch_balances
BEFORE INSERT OR UPDATE OF opening_balance_minor,closing_balance_minor,amounts_ciphertext ON wallet.import_batches
FOR EACH ROW WHEN (NEW.report_type='account_statement')
EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');
