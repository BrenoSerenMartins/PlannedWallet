ALTER TABLE wallet.workspaces
  ADD COLUMN encrypt_financial_writes boolean NOT NULL DEFAULT false;

CREATE FUNCTION wallet.require_protected_financial_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wallet AS $$
BEGIN
  IF to_jsonb(NEW)->TG_ARGV[0]='null'::jsonb AND EXISTS (
    SELECT 1 FROM wallet.workspaces w
    WHERE w.id=NEW.workspace_id AND w.user_id=NEW.user_id AND w.encrypt_financial_writes
  ) THEN
    RAISE EXCEPTION 'Financial payload must be encrypted for this workspace' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER protect_command_receipt_payload
BEFORE INSERT OR UPDATE OF result,result_ciphertext ON wallet.command_receipts
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('result_ciphertext');

CREATE TRIGGER protect_restore_payload
BEFORE INSERT OR UPDATE OF payload,payload_ciphertext ON wallet.restore_batches
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('payload_ciphertext');

CREATE TRIGGER protect_recognition_preview_payload
BEFORE INSERT OR UPDATE OF payload,payload_ciphertext ON wallet.recognition_previews
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('payload_ciphertext');

CREATE TRIGGER protect_recognition_change_payload
BEFORE INSERT OR UPDATE OF before_data,before_data_ciphertext ON wallet.recognition_changes
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('before_data_ciphertext');
