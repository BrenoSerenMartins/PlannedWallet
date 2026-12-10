import type { SourceEvidence } from '../integration/source-evidence.js';
import type { DatabaseService } from './index.js';

export type StoredSourceEvidence = {
  account_id: string;
  source_key: string;
  source_data: SourceEvidence;
  source_ciphertext: object | null;
};

export function sourceEvidenceRecordId(accountId: string, key: string) {
  return JSON.stringify([accountId, key]);
}

export function sourceEvidenceMetadata({ reference, date, reportType }: SourceEvidence) {
  return { reference, date, reportType };
}

export function readSourceEvidence(db: DatabaseService, row: StoredSourceEvidence) {
  return db.restoreProtectedPayload(
    'source-evidence',
    sourceEvidenceRecordId(row.account_id, row.source_key),
    row.source_data,
    row.source_ciphertext,
  );
}
