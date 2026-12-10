ALTER TABLE wallet.transactions
  ALTER COLUMN description DROP NOT NULL,
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN financial_ciphertext jsonb,
  ADD CONSTRAINT transaction_financial_representation CHECK (
    (financial_ciphertext IS NULL AND description IS NOT NULL AND amount_minor IS NOT NULL)
    OR (financial_ciphertext IS NOT NULL AND reversed_at IS NOT NULL
        AND description IS NULL AND amount_minor IS NULL
        AND balance_adjustment IS NULL AND merchant IS NULL AND counterparty IS NULL)
  );
