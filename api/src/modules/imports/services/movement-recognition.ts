import {
  comparableCounterpartyIdentifier as normalize,
  isSpecificCounterpartyIdentifier,
} from '../../../core/integration/counterparty-identifier.js';
import { recognizeMovement } from '../mappers/movement-engine.js';
export function reversal(bank: string, item: { description: string; amount: number }) {
  const signal = recognizeMovement(bank, item);
  return (
    (signal.kind === 'refund' && item.amount > 0) ||
    (signal.kind === 'saleCancellation' && item.amount < 0)
  );
}
export function adjacentDays(date: string) {
  const day = Date.parse(date);
  return [-1, 1].map((offset) => new Date(day + offset * 86400000).toISOString().slice(0, 10));
}
export function refundLabel(description: string) {
  return /^(?:reembolso|estorno|devolucao)(?: |$)/.test(normalize(description));
}
function merchant(description: string) {
  return normalize(description).replace(
    /^(?:(?:reembolso|estorno|devolucao|pagamento|compra|pix|com|de|do|da|no|cartao|qr) )+/,
    '',
  );
}
export function matchesRefund(
  item: { description: string; amount: number; sourceOperationId: string | null },
  origin: { description: string; amount: number; remaining: number; reference: string | null },
) {
  if (item.amount < 0) {
    const original = normalize(origin.description);
    return (
      original.startsWith('liberacao de dinheiro ') &&
      normalize(item.description) === 'cancelamento de ' + original &&
      origin.amount === -item.amount &&
      origin.remaining === origin.amount
    );
  }
  const name = merchant(item.description);
  return (
    origin.amount === -item.amount &&
    origin.remaining === Math.abs(item.amount) &&
    ((!!item.sourceOperationId && item.sourceOperationId === origin.reference) ||
      (name.length >= 5 &&
        isSpecificCounterpartyIdentifier(name) &&
        merchant(origin.description) === name))
  );
}

type Movement = {
  id: string;
  transactionDate: string;
  description: string;
  amount: number;
  sourceOperationId: string | null;
};
export function uniqueRefundPairs<T extends Movement>(
  items: T[],
  isPurchase: (item: T) => boolean,
  bank: string,
) {
  const purchases = new Map<number, T[]>();
  const pairs = new Map<string, T>();
  const claimed = new Set<string>();
  for (const item of items) {
    if (item.amount === 0 || !isPurchase(item) || reversal(bank, item)) continue;
    const bucket = purchases.get(-item.amount) ?? [];
    bucket.push(item);
    purchases.set(-item.amount, bucket);
  }
  for (const item of items) {
    if (!reversal(bank, item)) continue;
    const matches = purchases.get(item.amount)?.filter(
      (origin) =>
        origin.transactionDate <= item.transactionDate &&
        Date.parse(item.transactionDate) - Date.parse(origin.transactionDate) <= 90 * 86400000 &&
        matchesRefund(item, {
          ...origin,
          reference: origin.sourceOperationId,
          remaining: Math.abs(origin.amount),
        }),
    );
    if (matches?.length !== 1) continue;
    const origin = matches[0];
    if (claimed.has(origin.id)) {
      pairs.delete(origin.id);
      continue;
    }
    claimed.add(origin.id);
    pairs.set(origin.id, item);
  }
  return [...pairs].map(([purchaseId, refund]) => ({ purchaseId, refund }));
}

// Only repeated, consistent manual choices count. Never learn from a fallback.
export function trustedHistory(
  rows: { description: string; type: string; categoryId: string | null }[],
  bank?: string,
) {
  function keyFor(description: string) {
    if (bank === 'mercado_pago') {
      const signal = recognizeMovement(bank, { description, amount: -1 });
      if (
        signal.kind === 'purchase' &&
        signal.party &&
        /[a-z]/.test(signal.party) &&
        !/^(?:cartao|boleto|loja|compra|debito|credito|pix|transferencia|mercado pago)$/.test(
          signal.party,
        )
      )
        return 'purchase:' + signal.party;
    }
    return normalize(description);
  }
  const patterns = new Map<
    string,
    { type: string; categoryId: string | null; count: number; conflict: boolean }
  >();
  for (const row of rows) {
    const key = keyFor(row.description);
    if (!isSpecificCounterpartyIdentifier(key) || refundLabel(key)) continue;
    const current = patterns.get(key);
    if (!current)
      patterns.set(key, { type: row.type, categoryId: row.categoryId, count: 1, conflict: false });
    else if (current.type !== row.type || current.categoryId !== row.categoryId)
      current.conflict = true;
    else current.count++;
  }
  return (description: string) => {
    const pattern = patterns.get(keyFor(description));
    return pattern && pattern.count >= 2 && !pattern.conflict ? pattern : undefined;
  };
}
