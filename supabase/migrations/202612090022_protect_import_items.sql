ALTER TABLE wallet.import_items
  ALTER COLUMN amount_minor DROP NOT NULL,
  ALTER COLUMN description DROP NOT NULL,
  ALTER COLUMN report_metadata DROP NOT NULL,
  ADD COLUMN financial_ciphertext jsonb,
  ADD CONSTRAINT import_item_financial_representation CHECK (
    (financial_ciphertext IS NULL AND amount_minor IS NOT NULL AND description IS NOT NULL
      AND report_metadata IS NOT NULL)
    OR (financial_ciphertext IS NOT NULL AND amount_minor IS NULL AND description IS NULL
      AND balance_after_minor IS NULL AND report_metadata IS NULL)
  );

CREATE TRIGGER protect_import_item_financial_data
BEFORE INSERT OR UPDATE OF amount_minor,description,balance_after_minor,report_metadata,financial_ciphertext ON wallet.import_items
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('financial_ciphertext');
