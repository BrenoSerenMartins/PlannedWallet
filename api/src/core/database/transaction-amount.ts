import type { DatabaseService } from './index.js';

export const transactionAmountEntity = 'transaction-amount';

export type StoredTransactionAmount = {
  id: string;
  amount_minor: string | number | null;
  amount_ciphertext?: object | null;
};

export async function readTransactionAmount(db: DatabaseService, row: StoredTransactionAmount) {
  const value = await db.restoreProtectedPayload(
    transactionAmountEntity,
    row.id,
    row.amount_minor,
    row.amount_ciphertext ?? null,
  );
  if (value == null) throw new Error('Transaction amount is unavailable.');
  return BigInt(value);
}

export async function sumTransactionAmounts(
  db: DatabaseService,
  rows: StoredTransactionAmount[],
  absolute = false,
) {
  let sum = 0n;
  for (const row of rows) {
    const amount = await readTransactionAmount(db, row);
    sum += absolute && amount < 0n ? -amount : amount;
  }
  return sum;
}
