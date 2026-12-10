ALTER TABLE wallet.transactions
  ADD COLUMN description_ciphertext jsonb,
  DROP CONSTRAINT transaction_financial_representation,
  ADD CONSTRAINT transaction_financial_representation CHECK (
    (financial_ciphertext IS NULL AND amount_minor IS NOT NULL
      AND ((description IS NULL) = (description_ciphertext IS NOT NULL)))
    OR (financial_ciphertext IS NOT NULL AND reversed_at IS NOT NULL
      AND description IS NULL AND description_ciphertext IS NULL AND amount_minor IS NULL
      AND balance_adjustment IS NULL AND merchant IS NULL AND counterparty IS NULL)
  );

CREATE TRIGGER protect_transaction_description
BEFORE INSERT OR UPDATE OF description,description_ciphertext ON wallet.transactions
FOR EACH ROW WHEN (NEW.financial_ciphertext IS NULL)
EXECUTE FUNCTION wallet.require_protected_financial_write('description_ciphertext');
