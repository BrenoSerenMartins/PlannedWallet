CREATE FUNCTION wallet.apply_transaction_action_totals(owner_id uuid, space_id uuid, changes jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE delta record;
BEGIN
  FOR delta IN
    SELECT (state.value->>'transactionDate')::date AS day,
           (state.value->>'accountId')::uuid AS account,
           state.value->>'transactionType' AS kind,
           (state.value->>'categoryId')::uuid AS category,
           sum(state.amount * state.direction) AS net,
           sum(greatest(state.amount,0) * state.direction) AS inflow,
           sum(greatest(-state.amount,0) * state.direction) AS outflow,
           sum(state.direction) AS entries
    FROM jsonb_array_elements(changes) AS change(value)
    CROSS JOIN LATERAL (
      SELECT side.value,side.direction,(side.value->>'amountMinor')::numeric AS amount
      FROM (VALUES (change.value->'before',-1),(change.value->'after',1)) side(value,direction)
      WHERE side.value->>'reversedAt' IS NULL AND side.value->>'amountMinor' IS NOT NULL
    ) state
    GROUP BY day,account,kind,category
    HAVING sum(state.direction)<>0 OR sum(state.amount * state.direction)<>0
       OR sum(greatest(state.amount,0) * state.direction)<>0
       OR sum(greatest(-state.amount,0) * state.direction)<>0
    ORDER BY day,account,kind,category
  LOOP
    PERFORM wallet.apply_daily_total_delta(
      owner_id,space_id,delta.day,delta.account,delta.kind,delta.category,
      delta.net,delta.inflow,delta.outflow,delta.entries
    );
  END LOOP;
END;
$$;

DROP TRIGGER maintain_ledger_daily_totals ON wallet.transactions;
CREATE TRIGGER maintain_ledger_daily_totals
AFTER INSERT OR UPDATE OR DELETE ON wallet.transactions
FOR EACH ROW
WHEN (nullif(current_setting('wallet.transaction_action',true),'') IS NULL)
EXECUTE FUNCTION wallet.maintain_ledger_daily_totals();

ALTER VIEW wallet.ledger_daily_totals_read RENAME TO ledger_daily_totals_base_read;

-- Nested services can consult balances before the action's handler has updated the rollups.
CREATE VIEW wallet.ledger_daily_totals_read WITH (security_invoker=true) AS
WITH pending_groups AS (
  SELECT DISTINCT c.user_id,c.workspace_id,(g.state->>'transactionDate')::date AS transaction_date,
    (g.state->>'accountId')::uuid AS account_id,g.state->>'transactionType' AS transaction_type,
    (g.state->>'categoryId')::uuid AS category_id
  FROM wallet.transaction_action_changes c
  CROSS JOIN LATERAL (VALUES (c.before_state),(c.after_state)) g(state)
  WHERE g.state IS NOT NULL AND g.state->>'reversedAt' IS NULL
    AND c.action_id=nullif(current_setting('wallet.transaction_action',true),'')::uuid
)
SELECT d.* FROM wallet.ledger_daily_totals_base_read d
WHERE NOT EXISTS (
  SELECT 1 FROM pending_groups p WHERE p.user_id=d.user_id AND p.workspace_id=d.workspace_id
    AND p.transaction_date=d.transaction_date AND p.account_id=d.account_id
    AND p.transaction_type=d.transaction_type AND p.category_id IS NOT DISTINCT FROM d.category_id
)
UNION ALL
SELECT p.user_id,p.workspace_id,p.transaction_date,p.account_id,p.transaction_type,p.category_id,
  sum(t.amount_minor),sum(greatest(t.amount_minor,0)),sum(greatest(-t.amount_minor,0)),count(*)
FROM pending_groups p JOIN wallet.transactions t
  ON p.user_id=t.user_id AND p.workspace_id=t.workspace_id
  AND p.transaction_date=t.transaction_date AND p.account_id=t.account_id
  AND p.transaction_type=t.transaction_type AND p.category_id IS NOT DISTINCT FROM t.category_id
WHERE t.reversed_at IS NULL
GROUP BY p.user_id,p.workspace_id,p.transaction_date,p.account_id,p.transaction_type,p.category_id;

GRANT SELECT ON wallet.ledger_daily_totals_read TO plannedwallet_runtime;
