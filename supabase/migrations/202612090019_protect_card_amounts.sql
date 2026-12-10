ALTER TABLE wallet.credit_cards
  ALTER COLUMN limit_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT credit_cards_amount_representation
    CHECK ((limit_minor IS NULL) = (amounts_ciphertext IS NOT NULL));

CREATE TRIGGER protect_credit_cards_amount
BEFORE INSERT OR UPDATE OF limit_minor, amounts_ciphertext ON wallet.credit_cards
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

ALTER TABLE wallet.card_purchases
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT card_purchases_amount_representation
    CHECK ((amount_minor IS NULL) = (amounts_ciphertext IS NOT NULL));

CREATE TRIGGER protect_card_purchases_amount
BEFORE INSERT OR UPDATE OF amount_minor, amounts_ciphertext ON wallet.card_purchases
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

ALTER TABLE wallet.card_bill_entries
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT card_bill_entries_amount_representation
    CHECK ((amount_minor IS NULL) = (amounts_ciphertext IS NOT NULL));

CREATE TRIGGER protect_card_bill_entries_amount
BEFORE INSERT OR UPDATE OF amount_minor, amounts_ciphertext ON wallet.card_bill_entries
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

ALTER TABLE wallet.card_payments
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT card_payments_amount_representation
    CHECK ((amount_minor IS NULL) = (amounts_ciphertext IS NOT NULL));

CREATE TRIGGER protect_card_payments_amount
BEFORE INSERT OR UPDATE OF amount_minor, amounts_ciphertext ON wallet.card_payments
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

ALTER TABLE wallet.card_recurring_rules
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT card_recurring_rules_amount_representation
    CHECK ((amount_minor IS NULL) = (amounts_ciphertext IS NOT NULL));

CREATE TRIGGER protect_card_recurring_rules_amount
BEFORE INSERT OR UPDATE OF amount_minor, amounts_ciphertext ON wallet.card_recurring_rules
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

ALTER TABLE wallet.card_purchases
  ALTER COLUMN description DROP NOT NULL,
  ADD COLUMN description_ciphertext jsonb,
  ADD CONSTRAINT card_purchases_description_representation
    CHECK ((description IS NULL) = (description_ciphertext IS NOT NULL));

CREATE TRIGGER protect_card_purchases_description
BEFORE INSERT OR UPDATE OF description, description_ciphertext ON wallet.card_purchases
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('description_ciphertext');

ALTER TABLE wallet.card_bill_entries
  ALTER COLUMN description DROP NOT NULL,
  ADD COLUMN description_ciphertext jsonb,
  ADD CONSTRAINT card_bill_entries_description_representation
    CHECK ((description IS NULL) = (description_ciphertext IS NOT NULL));

CREATE TRIGGER protect_card_bill_entries_description
BEFORE INSERT OR UPDATE OF description, description_ciphertext ON wallet.card_bill_entries
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('description_ciphertext');
