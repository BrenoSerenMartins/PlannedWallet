ALTER TABLE wallet.wealth_history
  ALTER COLUMN data DROP NOT NULL,
  ADD COLUMN data_ciphertext jsonb,
  ADD CONSTRAINT wealth_history_data_representation
    CHECK ((data IS NULL) <> (data_ciphertext IS NULL));

ALTER TABLE wallet.investment_events
  ALTER COLUMN before_state DROP NOT NULL,
  ALTER COLUMN details DROP NOT NULL,
  ADD COLUMN before_state_ciphertext jsonb,
  ADD COLUMN details_ciphertext jsonb,
  ADD CONSTRAINT investment_before_state_representation
    CHECK ((before_state IS NULL) <> (before_state_ciphertext IS NULL)),
  ADD CONSTRAINT investment_details_representation
    CHECK ((details IS NULL) <> (details_ciphertext IS NULL));
