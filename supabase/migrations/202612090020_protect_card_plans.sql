ALTER TABLE wallet.monthly_plans
  ALTER COLUMN card_plans DROP NOT NULL,
  ADD COLUMN card_plans_ciphertext jsonb,
  ADD CONSTRAINT monthly_plan_cards_representation
    CHECK ((card_plans IS NULL) = (card_plans_ciphertext IS NOT NULL));

CREATE TRIGGER protect_monthly_plan_cards
BEFORE INSERT OR UPDATE OF card_plans, card_plans_ciphertext ON wallet.monthly_plans
FOR EACH ROW WHEN (NEW.card_plans IS DISTINCT FROM '[]'::jsonb)
EXECUTE FUNCTION wallet.require_protected_financial_write('card_plans_ciphertext');
