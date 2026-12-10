ALTER TABLE wallet.commitment_schedules
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN amount_ciphertext jsonb,
  ADD CONSTRAINT commitment_amount_representation
    CHECK ((amount_minor IS NULL) <> (amount_ciphertext IS NULL));

ALTER TABLE wallet.commitment_occurrences
  ALTER COLUMN snapshot DROP NOT NULL,
  ADD COLUMN snapshot_ciphertext jsonb,
  ADD CONSTRAINT commitment_snapshot_representation
    CHECK ((snapshot IS NULL) <> (snapshot_ciphertext IS NULL));
