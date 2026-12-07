CREATE INDEX ledger_daily_totals_account_date
  ON wallet.ledger_daily_totals (workspace_id, user_id, account_id, transaction_date)
  INCLUDE (amount_minor);
