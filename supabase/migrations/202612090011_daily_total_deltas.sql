DROP TRIGGER prepare_daily_totals_on_transaction_write ON wallet.transactions;
DROP FUNCTION wallet.prepare_daily_totals_on_transaction_write();
DROP FUNCTION wallet.prepare_daily_total_write(uuid,uuid,date,uuid,text,uuid);

ALTER TABLE wallet.daily_total_reseal_queue ADD COLUMN previous_ciphertext jsonb;

CREATE FUNCTION wallet.apply_daily_total_delta(
  owner_id uuid, space_id uuid, day date, account uuid, kind text, category uuid,
  net numeric, inflow numeric, outflow numeric, entries bigint
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE protected_write boolean;
DECLARE previous jsonb;
BEGIN
  SELECT encrypt_financial_writes INTO protected_write
    FROM wallet.workspaces WHERE id=space_id AND user_id=owner_id FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  -- An insert and its conflict handler take the same lock as a migration of this group.
  INSERT INTO wallet.ledger_daily_totals AS daily (
    user_id,workspace_id,transaction_date,account_id,transaction_type,category_id,
    amount_minor,inflow_minor,outflow_minor,entry_count
  ) VALUES (owner_id,space_id,day,account,kind,category,0,0,0,0)
  ON CONFLICT (user_id,workspace_id,transaction_date,account_id,transaction_type,category_id)
  DO UPDATE SET entry_count=daily.entry_count
  RETURNING daily.amounts_ciphertext INTO previous;

  IF previous IS NOT NULL OR protected_write THEN
    INSERT INTO wallet.daily_total_reseal_queue (
      user_id,workspace_id,transaction_date,account_id,transaction_type,category_id,previous_ciphertext
    ) VALUES (owner_id,space_id,day,account,kind,category,previous)
    ON CONFLICT DO NOTHING;
  END IF;

  UPDATE wallet.ledger_daily_totals d
  SET amount_minor=coalesce(d.amount_minor,0)+net,
      inflow_minor=coalesce(d.inflow_minor,0)+inflow,
      outflow_minor=coalesce(d.outflow_minor,0)+outflow,
      entry_count=d.entry_count+entries,
      amounts_ciphertext=NULL
  WHERE d.user_id=owner_id AND d.workspace_id=space_id AND d.transaction_date=day
    AND d.account_id=account AND d.transaction_type=kind
    AND d.category_id IS NOT DISTINCT FROM category;

  DELETE FROM wallet.ledger_daily_totals d
  WHERE d.user_id=owner_id AND d.workspace_id=space_id AND d.transaction_date=day
    AND d.account_id=account AND d.transaction_type=kind
    AND d.category_id IS NOT DISTINCT FROM category AND d.entry_count=0
    AND NOT EXISTS (
      SELECT 1 FROM wallet.daily_total_reseal_queue q
      WHERE q.user_id=d.user_id AND q.workspace_id=d.workspace_id
        AND q.transaction_date=d.transaction_date AND q.account_id=d.account_id
        AND q.transaction_type=d.transaction_type AND q.category_id IS NOT DISTINCT FROM d.category_id
    );
END;
$$;

CREATE OR REPLACE FUNCTION wallet.maintain_ledger_daily_totals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changes record;
BEGIN
  IF TG_OP='UPDATE' AND
     ROW(OLD.user_id,OLD.workspace_id,OLD.transaction_date,OLD.account_id,OLD.transaction_type,
         OLD.category_id,OLD.amount_minor,OLD.reversed_at)
     IS NOT DISTINCT FROM
     ROW(NEW.user_id,NEW.workspace_id,NEW.transaction_date,NEW.account_id,NEW.transaction_type,
         NEW.category_id,NEW.amount_minor,NEW.reversed_at)
  THEN RETURN NULL; END IF;

  FOR changes IN
    SELECT user_id,workspace_id,day,account,kind,category,
           sum(amount * direction) AS net,
           sum(greatest(amount,0) * direction) AS inflow,
           sum(greatest(-amount,0) * direction) AS outflow,
           sum(direction) AS entries
    FROM (
      SELECT OLD.user_id,OLD.workspace_id,OLD.transaction_date,OLD.account_id,
             OLD.transaction_type,OLD.category_id,OLD.amount_minor::numeric,-1
      WHERE TG_OP<>'INSERT' AND OLD.reversed_at IS NULL
      UNION ALL
      SELECT NEW.user_id,NEW.workspace_id,NEW.transaction_date,NEW.account_id,
             NEW.transaction_type,NEW.category_id,NEW.amount_minor::numeric,1
      WHERE TG_OP<>'DELETE' AND NEW.reversed_at IS NULL
    ) event(user_id,workspace_id,day,account,kind,category,amount,direction)
    GROUP BY user_id,workspace_id,day,account,kind,category
    ORDER BY user_id,workspace_id,day,account,kind,category
  LOOP
    PERFORM wallet.apply_daily_total_delta(
      changes.user_id,changes.workspace_id,changes.day,changes.account,changes.kind,changes.category,
      changes.net,changes.inflow,changes.outflow,changes.entries
    );
  END LOOP;
  RETURN NULL;
END;
$$;

-- Pending encrypted groups contain only deltas until the API applies the encrypted base.
CREATE OR REPLACE VIEW wallet.ledger_daily_totals_read WITH (security_invoker=true) AS
WITH totals AS NOT MATERIALIZED (
  SELECT d.*, (d.amounts_ciphertext IS NOT NULL OR q.previous_ciphertext IS NOT NULL) AS needs_base
  FROM wallet.ledger_daily_totals d
  LEFT JOIN wallet.daily_total_reseal_queue q ON q.user_id=d.user_id AND q.workspace_id=d.workspace_id
    AND q.transaction_date=d.transaction_date AND q.account_id=d.account_id
    AND q.transaction_type=d.transaction_type AND q.category_id IS NOT DISTINCT FROM d.category_id
  WHERE d.entry_count>0
)
SELECT user_id,workspace_id,transaction_date,account_id,transaction_type,category_id,
       amount_minor,inflow_minor,outflow_minor,entry_count
FROM totals WHERE NOT needs_base
UNION ALL
SELECT d.user_id,d.workspace_id,d.transaction_date,d.account_id,d.transaction_type,d.category_id,
       sums.amount_minor,sums.inflow_minor,sums.outflow_minor,d.entry_count
FROM totals d
CROSS JOIN LATERAL (
  SELECT coalesce(sum(t.amount_minor),0) AS amount_minor,
         coalesce(sum(greatest(t.amount_minor,0)),0) AS inflow_minor,
         coalesce(sum(greatest(-t.amount_minor,0)),0) AS outflow_minor
  FROM wallet.transactions t
  WHERE t.user_id=d.user_id AND t.workspace_id=d.workspace_id
    AND t.transaction_date=d.transaction_date AND t.account_id=d.account_id
    AND t.transaction_type=d.transaction_type AND t.category_id IS NOT DISTINCT FROM d.category_id
    AND t.reversed_at IS NULL
) sums
WHERE d.needs_base;
