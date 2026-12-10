ALTER TABLE wallet.transactions
  ADD COLUMN labels_ciphertext jsonb,
  ADD CONSTRAINT transaction_labels_representation CHECK (
    labels_ciphertext IS NULL OR (
      merchant IS NULL AND counterparty IS NULL AND financial_ciphertext IS NULL
    )
  );
