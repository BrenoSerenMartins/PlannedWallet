ALTER TABLE wallet.transaction_sources
  ADD COLUMN source_ciphertext jsonb,
  ADD CONSTRAINT source_evidence_encrypted_metadata CHECK (
    source_ciphertext IS NULL OR source_data - 'reference' - 'date' - 'reportType' = '{}'::jsonb
  );

CREATE TRIGGER protect_source_evidence
BEFORE INSERT OR UPDATE OF source_data,source_ciphertext ON wallet.transaction_sources
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('source_ciphertext');
