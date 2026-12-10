ALTER TABLE wallet.financial_accounts
  ALTER COLUMN opening_balance_minor DROP NOT NULL,
  ADD COLUMN opening_balance_ciphertext jsonb,
  ADD CONSTRAINT account_opening_balance_representation
    CHECK ((opening_balance_minor IS NULL) <> (opening_balance_ciphertext IS NULL));
