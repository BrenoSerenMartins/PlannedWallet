ALTER TABLE wallet.investment_holdings
  ALTER COLUMN capital_minor DROP NOT NULL,
  ALTER COLUMN market_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT investment_holding_amounts_representation CHECK (
    (capital_minor IS NULL) = (amounts_ciphertext IS NOT NULL)
    AND (market_minor IS NULL) = (amounts_ciphertext IS NOT NULL)
  );

ALTER TABLE wallet.investment_events
  ALTER COLUMN amount_minor DROP NOT NULL,
  ALTER COLUMN capital_removed_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT investment_event_amounts_representation CHECK (
    (amount_minor IS NULL) = (amounts_ciphertext IS NOT NULL)
    AND (capital_removed_minor IS NULL) = (amounts_ciphertext IS NOT NULL)
  );

ALTER TABLE wallet.wealth_items
  ALTER COLUMN value_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT wealth_item_amount_representation
    CHECK ((value_minor IS NULL) = (amounts_ciphertext IS NOT NULL));
