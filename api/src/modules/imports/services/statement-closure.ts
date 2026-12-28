import { ConflictException } from '@nestjs/common';
import { comparableCounterpartyIdentifier as normalize } from '../../../core/integration/index.js';
import type { SavedImportItem } from '../contracts/statement.js';
import { classifyMercadoPagoMovement } from '../mappers/mercado-pago/statement.mapper.js';

export interface StatementMovement {
  id: string;
  date: string;
  amount: number;
  description: string;
  reference: string | null;
  version: number;
  protected: boolean;
  refundOfId?: string | null;
  explicit: boolean;
  type: string;
  batchId: string | null;
  sourceRow: number | null;
}
export function compareStatement(
  items: SavedImportItem[],
  rows: StatementMovement[],
  institution: string,
  batchId: string,
) {
  const remaining = new Map(rows.map((row) => [row.id, row]));
  const matches: {
    item: SavedImportItem;
    row: StatementMovement;
    neutral: boolean;
    corrected: boolean;
  }[] = [];
  const missing: SavedImportItem[] = [];
  const buckets = new Map<string, StatementMovement[]>();
  for (const row of rows) {
    const key = row.date + ':' + row.amount;
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  // A sale and its reversal can share a bank reference. Never join across signs.
  const key = (reference: string, amount: number) => JSON.stringify([reference, Math.sign(amount)]);
  const unique = new Map<string, StatementMovement | null>();
  const seen = new Set<string>();
  for (const row of rows)
    if (row.reference) {
      const k = key(row.reference, row.amount);
      unique.set(k, unique.has(k) ? null : row);
    }
  for (const item of items)
    if (item.sourceOperationId) {
      const k = key(item.sourceOperationId, item.amount);
      if (seen.has(k)) unique.delete(k);
      seen.add(k);
    }
  const reserved = new Set([...unique].filter(([k]) => seen.has(k)).map(([, r]) => r?.id));
  for (const item of items) {
    const identified = item.sourceOperationId
      ? unique.get(key(item.sourceOperationId, item.amount))
      : undefined;
    const linked = item.linkedTransactionId ? remaining.get(item.linkedTransactionId) : undefined;
    const stable = identified && remaining.has(identified.id) ? identified : undefined;
    if (linked && stable && linked.id !== stable.id)
      throw new ConflictException(
        'A referência do banco aponta para outro lançamento. Confira o vínculo.',
      );

    const candidates = (buckets.get(item.transactionDate + ':' + item.amount) ?? []).filter(
      (row) => remaining.has(row.id) && (!reserved.has(row.id) || stable?.id === row.id),
    );
    const label = normalize(item.description);
    const exact = candidates.filter(
      (row) =>
        normalize(row.description) === label &&
        (!item.sourceOperationId || !row.reference || row.reference === item.sourceOperationId),
    );
    const references = item.sourceOperationId
      ? candidates.filter((row) => row.reference === item.sourceOperationId)
      : [];
    const row =
      stable ??
      candidates.find(
        (r) =>
          r.id === item.linkedTransactionId ||
          (r.batchId === batchId && r.sourceRow === item.sourceRow),
      ) ??
      (references.length === 1 ? references[0] : undefined) ??
      (exact.length === 1 ? exact[0] : undefined);
    if (!row) {
      if (exact.length > 1 || references.length > 1)
        throw new ConflictException(
          'Há movimentos iguais. Vincule cada ocorrência antes de fechar.',
        );
      missing.push(item);
      continue;
    }
    remaining.delete(row.id);
    matches.push({
      item,
      row,
      corrected:
        row.amount !== item.amount ||
        row.date !== item.transactionDate ||
        row.description !== item.description,
      neutral:
        institution === 'mercado_pago' &&
        !row.explicit &&
        !row.protected &&
        row.type !== 'transfer' &&
        classifyMercadoPagoMovement(item) === 'transfer',
    });
  }
  return { matches, missing, extra: [...remaining.values()] };
}
