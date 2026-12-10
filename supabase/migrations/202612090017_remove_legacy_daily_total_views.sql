DROP VIEW wallet.ledger_daily_totals_read;
DROP VIEW wallet.ledger_daily_totals_base_read;

CREATE VIEW wallet.ledger_daily_total_entries WITH (security_invoker=true) AS
SELECT d.user_id,d.workspace_id,d.transaction_date,d.account_id,d.transaction_type,d.category_id,
       coalesce(d.amount_minor,0) AS amount_minor,coalesce(d.inflow_minor,0) AS inflow_minor,
       coalesce(d.outflow_minor,0) AS outflow_minor,d.entry_count,
       coalesce(d.amounts_ciphertext,q.previous_ciphertext) AS amounts_ciphertext
FROM wallet.ledger_daily_totals d
LEFT JOIN wallet.daily_total_reseal_queue q ON q.user_id=d.user_id AND q.workspace_id=d.workspace_id
  AND q.transaction_date=d.transaction_date AND q.account_id=d.account_id
  AND q.transaction_type=d.transaction_type AND q.category_id IS NOT DISTINCT FROM d.category_id
UNION ALL
SELECT c.user_id,c.workspace_id,(side.state->>'transactionDate')::date,
       (side.state->>'accountId')::uuid,side.state->>'transactionType',
       (side.state->>'categoryId')::uuid,
       amount.value * side.direction,
       greatest(amount.value,0) * side.direction,
       greatest(-amount.value,0) * side.direction,
       side.direction::bigint,NULL::jsonb
FROM wallet.transaction_action_changes c
CROSS JOIN LATERAL (VALUES (c.before_state,-1),(c.after_state,1)) side(state,direction)
CROSS JOIN LATERAL (SELECT (side.state->>'amountMinor')::numeric AS value) amount
WHERE c.action_id=nullif(current_setting('wallet.transaction_action',true),'')::uuid
  AND side.state->>'reversedAt' IS NULL AND amount.value IS NOT NULL;

GRANT SELECT ON wallet.ledger_daily_total_entries TO plannedwallet_runtime;
