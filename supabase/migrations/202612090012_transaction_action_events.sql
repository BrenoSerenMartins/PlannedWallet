CREATE UNLOGGED TABLE wallet.transaction_action_changes (
  action_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  before_state jsonb,
  after_state jsonb,
  PRIMARY KEY (action_id, transaction_id)
);
ALTER TABLE wallet.transaction_action_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.transaction_action_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY transaction_action_changes_scope ON wallet.transaction_action_changes
  TO plannedwallet_runtime
  USING (user_id=wallet.current_user_id() AND workspace_id=wallet.current_workspace_id())
  WITH CHECK (user_id=wallet.current_user_id() AND workspace_id=wallet.current_workspace_id());
GRANT SELECT, INSERT, DELETE ON wallet.transaction_action_changes TO plannedwallet_runtime;
GRANT UPDATE (after_state) ON wallet.transaction_action_changes TO plannedwallet_runtime;

CREATE FUNCTION wallet.transaction_action_state(t wallet.transactions) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'accountId',t.account_id,'categoryId',t.category_id,'transactionDate',t.transaction_date,
    'transactionType',t.transaction_type,'amountMinor',t.amount_minor::text,'updatedAt',t.updated_at,
    'reversedAt',t.reversed_at,'refundOfId',t.refund_of_id,'transferGroupId',t.transfer_group_id,
    'version',t.version
  );
$$;

CREATE FUNCTION wallet.capture_transaction_action() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active_action text := nullif(current_setting('wallet.transaction_action',true),'');
DECLARE before_state jsonb;
DECLARE after_state jsonb;
BEGIN
  IF active_action IS NULL THEN RETURN NULL; END IF;
  IF TG_OP<>'INSERT' THEN before_state := wallet.transaction_action_state(OLD); END IF;
  IF TG_OP<>'DELETE' THEN after_state := wallet.transaction_action_state(NEW); END IF;
  IF before_state IS NOT DISTINCT FROM after_state THEN RETURN NULL; END IF;
  INSERT INTO wallet.transaction_action_changes (
    action_id,transaction_id,workspace_id,user_id,before_state,after_state
  ) VALUES (
    active_action::uuid,coalesce(NEW.id,OLD.id),coalesce(NEW.workspace_id,OLD.workspace_id),
    coalesce(NEW.user_id,OLD.user_id),before_state,after_state
  )
  ON CONFLICT (action_id,transaction_id) DO UPDATE SET after_state=EXCLUDED.after_state;
  RETURN NULL;
END;
$$;

CREATE TRIGGER capture_transaction_action
AFTER INSERT OR UPDATE OR DELETE ON wallet.transactions
FOR EACH ROW EXECUTE FUNCTION wallet.capture_transaction_action();

CREATE FUNCTION wallet.require_transaction_action_consumed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM wallet.transaction_action_changes
             WHERE action_id=NEW.action_id AND transaction_id=NEW.transaction_id) THEN
    RAISE EXCEPTION 'Transaction action must be consumed before commit';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER require_transaction_action_consumed
AFTER INSERT ON wallet.transaction_action_changes DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION wallet.require_transaction_action_consumed();
