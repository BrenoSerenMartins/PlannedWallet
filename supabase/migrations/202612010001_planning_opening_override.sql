CREATE TABLE wallet.planning_opening_overrides (
  workspace_id uuid NOT NULL DEFAULT wallet.current_workspace_id() REFERENCES wallet.workspaces(id) ON DELETE CASCADE,
  month date NOT NULL CHECK (extract(day from month) = 1),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN -9007199254740991 AND 9007199254740991),
  PRIMARY KEY (workspace_id, month)
);
ALTER TABLE wallet.planning_opening_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.planning_opening_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY planning_opening_read ON wallet.planning_opening_overrides FOR SELECT TO plannedwallet_runtime
  USING (workspace_id = wallet.current_workspace_id() AND wallet.workspace_access(workspace_id));
CREATE POLICY planning_opening_write ON wallet.planning_opening_overrides FOR ALL TO plannedwallet_runtime
  USING (workspace_id = wallet.current_workspace_id() AND wallet.workspace_access(workspace_id, true))
  WITH CHECK (workspace_id = wallet.current_workspace_id() AND wallet.workspace_access(workspace_id, true));
GRANT SELECT, INSERT, UPDATE, DELETE ON wallet.planning_opening_overrides TO plannedwallet_runtime;
