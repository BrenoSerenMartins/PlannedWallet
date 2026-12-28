import { merchantHints } from './mercado-pago/merchant.js';
import {
  comparableCounterpartyIdentifier as normalize,
  isSpecificCounterpartyIdentifier,
} from '../../../core/integration/counterparty-identifier.js';
import type { ImportEntry, ParsedStatement } from '../contracts/statement.js';

type Bank = NonNullable<ParsedStatement['institution']>;
type Type = ImportEntry['transactionType'];
type Kind =
  | 'pocket'
  | 'refund'
  | 'saleCancellation'
  | 'sale'
  | 'cardPayment'
  | 'interest'
  | 'pix'
  | 'purchase'
  | 'bill'
  | 'subscription'
  | 'benefit'
  | 'transfer'
  | 'other';
type Rule = {
  pattern: RegExp;
  kind: Kind;
  direction?: 'income' | 'expense';
  categories?: string[];
  party?: boolean;
};
const refunds: Rule = {
  kind: 'refund',
  pattern: /^(?:reembolso|estorno|devolucao)(?: |$)/,
  direction: 'income',
};
const cards: Rule = {
  kind: 'cardPayment',
  pattern: /^(?:pagamento|pgto|pag) (?:de |da )?fatura(?: |$)/,
  direction: 'expense',
};
const pix: Rule[] = [
  { kind: 'pix', pattern: /^pix enviado(?: (.+))?$/, direction: 'expense', party: true },
  { kind: 'pix', pattern: /^pix recebido(?: (.+))?$/, direction: 'income', party: true },
];
const rules: Record<Bank, Rule[]> = {
  mercado_pago: [
    {
      kind: 'pocket',
      pattern: /^(?:reserva por gastos?|dinheiro reservado|dinheiro retirado)(?: (.+))?$/,
    },
    {
      kind: 'saleCancellation',
      pattern: /^cancelamento de liberacao de dinheiro(?: |$)/,
      direction: 'expense',
    },
    {
      kind: 'sale',
      pattern: /^liberacao de dinheiro(?: |$)/,
      direction: 'income',
      categories: ['Vendas'],
    },
    refunds,
    cards,
    ...pix,
    {
      kind: 'interest',
      pattern: /^rendimentos?(?: da conta| de saldo)?$/,
      direction: 'income',
      categories: ['Rendimentos', 'Juros recebidos'],
    },
    {
      kind: 'subscription',
      pattern: /^pagamento de assinatura(?: (.+))?$/,
      direction: 'expense',
      party: true,
      categories: ['Assinaturas'],
    },
    { kind: 'bill', pattern: /^pagamento de conta(?: (.+))?$/, direction: 'expense', party: true },
    {
      kind: 'purchase',
      pattern: /^pagamento (?:com (?:qr )?pix|em loja fisica)(?: (.+))?$/,
      direction: 'expense',
      party: true,
    },
    { kind: 'purchase', pattern: /^pagamento (.+)$/, direction: 'expense', party: true },
    {
      kind: 'transfer',
      pattern: /^transferencia recebida(?: (.+))?$/,
      direction: 'income',
      party: true,
    },
    {
      kind: 'transfer',
      pattern: /^transferencia enviada(?: (.+))?$/,
      direction: 'expense',
      party: true,
    },
  ],
  alelo: [
    {
      kind: 'benefit',
      pattern: /^seu beneficio caiu$/,
      direction: 'income',
      categories: ['Vale alimentação', 'Benefícios'],
    },
  ],
  banco_do_brasil: [refunds, cards, ...pix],
  c6: [refunds, cards, ...pix],
};
export function recognizeMovement(bank: string, item: { description: string; amount: number }) {
  const label = normalize(item.description);
  const sign: Type = item.amount > 0 ? 'income' : item.amount < 0 ? 'expense' : 'unclassified';
  const bankRules = Object.hasOwn(rules, bank) ? rules[bank as Bank] : [];
  for (const rule of bankRules) {
    const match = rule.pattern.exec(label);
    if (!match) continue;
    const mismatch = rule.direction && rule.direction !== sign;
    const transactionType: Type =
      !item.amount || mismatch ? 'unclassified' : rule.kind === 'pocket' ? 'transfer' : sign;
    const party =
      rule.party && match[1] && match[1].length >= 5 && isSpecificCounterpartyIdentifier(match[1])
        ? match[1]
        : undefined;
    const hints =
      bank === 'mercado_pago' &&
      transactionType === 'expense' &&
      party &&
      ['purchase', 'subscription', 'pix'].includes(rule.kind)
        ? merchantHints(party)
        : undefined;
    return {
      brand: hints?.brand,
      kind: rule.kind,
      transactionType,
      party,
      categories: [...(hints?.categories ?? []), ...(rule.categories ?? [])],
      pocketName: rule.kind === 'pocket' ? match[1] : undefined,
    };
  }
  const transactionType: Type = bank === 'alelo' && sign === 'income' ? 'unclassified' : sign;
  return {
    brand: undefined,
    kind: 'other' as const,
    transactionType,
    party: undefined,
    categories: [],
    pocketName: undefined,
  };
}
export function mapStatement(statement: ParsedStatement, bank: Bank) {
  return statement.items.map((item) => ({
    ...item,
    transactionType:
      statement.reportType === 'settlement'
        ? ('unclassified' as const)
        : recognizeMovement(bank, item).transactionType,
  }));
}
