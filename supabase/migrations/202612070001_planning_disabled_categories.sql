ALTER TABLE wallet.monthly_plans
  ADD COLUMN disabled_category_ids uuid[] NOT NULL DEFAULT '{}';
