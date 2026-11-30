CREATE TABLE wallet.import_failures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  file_name text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX import_failures_history ON wallet.import_failures(workspace_id, actor_id, created_at DESC);
ALTER TABLE wallet.import_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.import_failures FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_import_failures ON wallet.import_failures TO plannedwallet_runtime
  USING (actor_id = wallet.actor_id() AND workspace_id = wallet.current_workspace_id())
  WITH CHECK (actor_id = wallet.actor_id() AND workspace_id = wallet.current_workspace_id());
GRANT SELECT, INSERT ON wallet.import_failures TO plannedwallet_runtime;
