ALTER TABLE wallet.account_balance_history
  ALTER COLUMN previous_base_minor DROP NOT NULL,
  ALTER COLUMN new_base_minor DROP NOT NULL,
  ADD COLUMN bases_ciphertext jsonb,
  ADD CONSTRAINT balance_history_bases_representation CHECK (
    (bases_ciphertext IS NULL AND previous_base_minor IS NOT NULL AND new_base_minor IS NOT NULL)
    OR (bases_ciphertext IS NOT NULL AND previous_base_minor IS NULL AND new_base_minor IS NULL)
  );

GRANT UPDATE (previous_base_minor, new_base_minor, bases_ciphertext)
  ON wallet.account_balance_history TO plannedwallet_runtime;
