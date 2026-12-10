import type { DatabaseService } from './index.js';

export const transactionDescriptionEntity = 'transaction-description';

export function readTransactionDescription(
  db: DatabaseService,
  id: string,
  description: string,
  ciphertext: object | null,
) {
  return db.restoreProtectedPayload(transactionDescriptionEntity, id, description, ciphertext);
}
