ALTER TABLE wallet.counterparties ADD COLUMN payment_card_id uuid;
ALTER TABLE wallet.counterparties ADD CONSTRAINT counterparty_payment_card_scope
  FOREIGN KEY (user_id,workspace_id,payment_card_id) REFERENCES wallet.credit_cards(user_id,workspace_id,id)
  ON DELETE SET NULL (payment_card_id);
CREATE INDEX counterparty_payment_card_idx ON wallet.counterparties(payment_card_id)
  WHERE payment_card_id IS NOT NULL;
