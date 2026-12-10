import type { DatabaseService } from './index.js';

export async function readImportBalances(
  db: DatabaseService,
  id: string,
  row: {
    opening_balance_minor: string | number | null;
    closing_balance_minor: string | number | null;
    amounts_ciphertext: object | null;
  },
) {
  const [opening, closing] = await db.restoreProtectedPayload(
    'import_batches',
    id,
    [row.opening_balance_minor, row.closing_balance_minor],
    row.amounts_ciphertext,
  );
  return { opening_balance_minor: opening, closing_balance_minor: closing };
}
