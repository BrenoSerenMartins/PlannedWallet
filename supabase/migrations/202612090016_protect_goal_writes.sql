ALTER TABLE wallet.savings_goals
  ALTER COLUMN target_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT savings_goal_amount_representation
    CHECK ((target_minor IS NULL) = (amounts_ciphertext IS NOT NULL));

ALTER TABLE wallet.goal_allocations
  ALTER COLUMN delta_minor DROP NOT NULL,
  ADD COLUMN amounts_ciphertext jsonb,
  ADD CONSTRAINT goal_allocation_amount_representation
    CHECK ((delta_minor IS NULL) = (amounts_ciphertext IS NOT NULL));

CREATE TRIGGER protect_savings_goal_amount
BEFORE INSERT OR UPDATE OF target_minor, amounts_ciphertext ON wallet.savings_goals
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

CREATE TRIGGER protect_goal_allocation_amount
BEFORE INSERT OR UPDATE OF delta_minor, amounts_ciphertext ON wallet.goal_allocations
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');
