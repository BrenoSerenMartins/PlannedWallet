import type { DatabaseService } from './index.js';

type ImportItemPayload = {
  amount_minor: string | number;
  description: string;
  balance_after_minor: string | number | null;
  report_metadata: object;
};

export async function readImportItem(
  db: DatabaseService,
  row: { id: string; financial_ciphertext: object | null } & Partial<ImportItemPayload>,
): Promise<ImportItemPayload> {
  const { amount_minor, description, balance_after_minor, report_metadata } = row;
  const payload = await db.restoreProtectedPayload(
    'import-item',
    row.id,
    { amount_minor, description, balance_after_minor, report_metadata },
    row.financial_ciphertext,
  );
  if (
    payload.amount_minor == null ||
    typeof payload.description !== 'string' ||
    !payload.report_metadata
  )
    throw new Error('Import item financial data is incomplete.');
  return {
    ...payload,
    amount_minor: payload.amount_minor,
    description: payload.description,
    balance_after_minor: payload.balance_after_minor ?? null,
    report_metadata: payload.report_metadata,
  };
}

export async function storeImportItem(db: DatabaseService, id: string, payload: ImportItemPayload) {
  const { ciphertext } = await db.prepareProtectedPayload('import-item', id, payload);
  if (!ciphertext) return { ...payload, financial_ciphertext: null };
  return {
    amount_minor: null,
    description: null,
    balance_after_minor: null,
    report_metadata: null,
    financial_ciphertext: ciphertext,
  };
}
