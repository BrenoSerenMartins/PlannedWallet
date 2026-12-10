ALTER TABLE wallet.planning_opening_overrides
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN amount_ciphertext jsonb,
  ADD CONSTRAINT planning_opening_amount_representation
    CHECK ((amount_minor IS NULL) <> (amount_ciphertext IS NULL));

ALTER TABLE wallet.monthly_plans
  ADD COLUMN amounts_encrypted boolean NOT NULL DEFAULT false,
  ADD COLUMN contribution_ciphertext jsonb,
  ADD CONSTRAINT monthly_plan_contribution_representation
    CHECK (contribution_minor IS NULL OR contribution_ciphertext IS NULL);

ALTER TABLE wallet.monthly_plan_lines
  ALTER COLUMN amount_minor DROP NOT NULL,
  ADD COLUMN amount_ciphertext jsonb,
  ADD CONSTRAINT monthly_plan_line_amount_representation
    CHECK ((amount_minor IS NULL) <> (amount_ciphertext IS NULL));
