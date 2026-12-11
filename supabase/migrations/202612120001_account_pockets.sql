ALTER TABLE wallet.financial_accounts
  ADD COLUMN parent_account_id uuid,
  ADD CONSTRAINT pocket_account_scope FOREIGN KEY (user_id,workspace_id,parent_account_id)
    REFERENCES wallet.financial_accounts(user_id,workspace_id,id),
  ADD CONSTRAINT pocket_reserve_type CHECK (
    parent_account_id IS NULL OR (type='reserve' AND parent_account_id<>id)
  );

CREATE UNIQUE INDEX pocket_account_name
  ON wallet.financial_accounts(user_id,workspace_id,parent_account_id,lower(name))
  WHERE parent_account_id IS NOT NULL AND archived_at IS NULL;

ALTER TABLE wallet.transfer_groups ADD COLUMN pocket_import boolean NOT NULL DEFAULT false;

ALTER TABLE wallet.financial_accounts ADD COLUMN pocket_aliases text[] NOT NULL DEFAULT '{}';
