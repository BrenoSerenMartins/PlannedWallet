ALTER TABLE wallet.account_balance_history
  ADD COLUMN details_encrypted boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT balance_history_encrypted_details_shape CHECK (
    NOT details_encrypted OR (
      bases_ciphertext IS NOT NULL
      AND NOT (previous_basis ? 'referenceBalance')
      AND NOT (new_basis ? 'referenceBalance')
      AND reason='Histórico protegido'
      AND details - 'knownSameDayIds' = '{}'::jsonb
    )
  );

GRANT UPDATE (previous_basis, new_basis, reason, details, details_encrypted)
  ON wallet.account_balance_history TO plannedwallet_runtime;
