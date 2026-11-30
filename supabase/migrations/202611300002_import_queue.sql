CREATE TABLE wallet.import_jobs (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL DEFAULT wallet.actor_id(),
  workspace_id uuid NOT NULL DEFAULT wallet.current_workspace_id(),
  file_name text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','review','failed')),
  payload jsonb,
  result jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz
);
CREATE INDEX import_jobs_history ON wallet.import_jobs(workspace_id, actor_id, created_at DESC);
ALTER TABLE wallet.import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.import_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_import_jobs ON wallet.import_jobs TO plannedwallet_runtime
  USING (actor_id = wallet.actor_id() AND workspace_id = wallet.current_workspace_id())
  WITH CHECK (actor_id = wallet.actor_id() AND workspace_id = wallet.current_workspace_id());
GRANT SELECT, INSERT, UPDATE ON wallet.import_jobs TO plannedwallet_runtime;
ALTER TABLE wallet.import_jobs DROP CONSTRAINT import_jobs_status_check;
ALTER TABLE wallet.import_jobs ADD CHECK (status IN ('queued','processing','review','completed','failed'));
ALTER TABLE wallet.import_jobs ADD COLUMN review_url text, ADD COLUMN statement_id uuid, ADD COLUMN invoice_id uuid;
CREATE TABLE wallet.import_preferences (
  workspace_id uuid PRIMARY KEY DEFAULT wallet.current_workspace_id(),
  automatic boolean NOT NULL DEFAULT false
);
ALTER TABLE wallet.import_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.import_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_import_preferences ON wallet.import_preferences TO plannedwallet_runtime
  USING (workspace_id = wallet.current_workspace_id())
  WITH CHECK (workspace_id = wallet.current_workspace_id());
GRANT SELECT, INSERT, UPDATE ON wallet.import_preferences TO plannedwallet_runtime;

CREATE FUNCTION wallet.pending_import_scopes()
RETURNS TABLE(actor_id uuid, workspace_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
BEGIN
  UPDATE wallet.import_jobs j SET payload=NULL
    WHERE j.status IN ('failed','review','completed') AND j.payload IS NOT NULL
      AND j.created_at < now()-interval '24 hours';
  RETURN QUERY
    SELECT j.actor_id,j.workspace_id
    FROM wallet.import_jobs j
    WHERE (j.status='queued' OR (j.status='processing' AND j.started_at < now()-interval '15 minutes'))
      AND EXISTS (SELECT 1 FROM wallet.workspace_members m
        WHERE m.workspace_id=j.workspace_id AND m.actor_id=j.actor_id AND m.role IN ('owner','editor'))
    GROUP BY j.actor_id,j.workspace_id ORDER BY min(j.created_at) LIMIT 20;
END;
$$;
REVOKE ALL ON FUNCTION wallet.pending_import_scopes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wallet.pending_import_scopes() TO plannedwallet_runtime;
