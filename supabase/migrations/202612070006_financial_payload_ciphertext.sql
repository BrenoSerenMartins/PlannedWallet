ALTER TABLE wallet.command_receipts
  ALTER COLUMN result DROP NOT NULL,
  ADD COLUMN result_ciphertext jsonb,
  ADD CONSTRAINT command_receipt_result_representation
    CHECK ((result IS NULL) <> (result_ciphertext IS NULL));

ALTER TABLE wallet.restore_batches
  ALTER COLUMN payload DROP NOT NULL,
  ADD COLUMN payload_ciphertext jsonb,
  ADD CONSTRAINT restore_batch_payload_representation
    CHECK ((payload IS NULL) <> (payload_ciphertext IS NULL));
