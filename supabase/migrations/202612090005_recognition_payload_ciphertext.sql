ALTER TABLE wallet.recognition_previews
  ALTER COLUMN payload DROP NOT NULL,
  ADD COLUMN payload_ciphertext jsonb,
  ADD CONSTRAINT recognition_preview_payload_representation
    CHECK ((payload IS NULL) <> (payload_ciphertext IS NULL));

ALTER TABLE wallet.recognition_changes
  ALTER COLUMN before_data DROP NOT NULL,
  ADD COLUMN before_data_ciphertext jsonb,
  ADD CONSTRAINT recognition_change_payload_representation
    CHECK ((before_data IS NULL) <> (before_data_ciphertext IS NULL));
