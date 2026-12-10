CREATE TABLE wallet.financial_crypto_jobs (
  workspace_id uuid PRIMARY KEY REFERENCES wallet.workspaces(id) ON DELETE CASCADE DEFAULT wallet.current_workspace_id(),
  user_id uuid NOT NULL DEFAULT wallet.current_user_id(),
  id uuid NOT NULL UNIQUE,
  encrypted boolean NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed')),
  converted bigint NOT NULL DEFAULT 0 CHECK(converted>=0),
  error_code text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE wallet.financial_crypto_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.financial_crypto_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY financial_crypto_job_owner ON wallet.financial_crypto_jobs TO plannedwallet_runtime
  USING(user_id=wallet.actor_id() AND workspace_id=wallet.current_workspace_id())
  WITH CHECK(user_id=wallet.actor_id() AND workspace_id=wallet.current_workspace_id());
GRANT SELECT, UPDATE(status,converted,error_code,updated_at) ON wallet.financial_crypto_jobs TO plannedwallet_runtime;

CREATE FUNCTION wallet.schedule_financial_crypto_job(job_id uuid, target boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE space_id uuid := wallet.current_workspace_id();
DECLARE owner_id uuid := wallet.actor_id();
DECLARE prior wallet.financial_crypto_jobs%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM wallet.workspaces WHERE id=space_id AND user_id=owner_id
      AND deleted_at IS NULL FOR UPDATE
  ) THEN
    RAISE EXCEPTION 'Only the workspace owner can schedule encryption migration' USING ERRCODE='42501';
  END IF;
  SELECT * INTO prior FROM wallet.financial_crypto_jobs WHERE workspace_id=space_id FOR UPDATE;
  IF FOUND AND prior.status IN ('queued','running') THEN RETURN; END IF;

  UPDATE wallet.workspaces SET encrypt_financial_writes=target WHERE id=space_id;
  INSERT INTO wallet.financial_crypto_jobs(workspace_id,user_id,id,encrypted,converted)
  VALUES (space_id,owner_id,job_id,target,
          CASE WHEN prior.status='failed' AND prior.encrypted=target THEN prior.converted ELSE 0 END)
  ON CONFLICT(workspace_id) DO UPDATE
  SET id=EXCLUDED.id,encrypted=EXCLUDED.encrypted,status='queued',
      converted=EXCLUDED.converted,error_code=NULL,updated_at=clock_timestamp();
END;
$$;

CREATE FUNCTION wallet.pending_financial_crypto_scopes()
RETURNS TABLE(actor_id uuid, workspace_id uuid) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog SET row_security=off AS $$
  SELECT j.user_id,j.workspace_id
  FROM wallet.financial_crypto_jobs j
  JOIN wallet.workspaces w ON w.id=j.workspace_id AND w.user_id=j.user_id AND w.deleted_at IS NULL
  WHERE j.status IN ('queued','running') ORDER BY j.updated_at,j.id LIMIT 20
$$;

REVOKE ALL ON FUNCTION wallet.schedule_financial_crypto_job(uuid,boolean),wallet.pending_financial_crypto_scopes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wallet.schedule_financial_crypto_job(uuid,boolean),wallet.pending_financial_crypto_scopes() TO plannedwallet_runtime;
