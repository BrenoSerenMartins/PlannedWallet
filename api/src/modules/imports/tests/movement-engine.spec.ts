import { it, expect } from 'vitest';
import { recognizeMovement } from '../mappers/movement-engine.js';
it.each([
  ['mercado_pago', 'Reserva por gasto Mercado', -10, 'pocket', 'transfer'],
  ['mercado_pago', 'Dinheiro retirado Mercado', 10, 'pocket', 'transfer'],
  ['mercado_pago', 'Pagamento de conta BANCO C6 S.A.', -10, 'bill', 'expense'],
  ['mercado_pago', 'Pagamento de fatura', -10, 'cardPayment', 'expense'],
  ['mercado_pago', 'Rendimentos', -10, 'interest', 'unclassified'],
  ['mercado_pago', 'Reembolso de compra', 10, 'refund', 'income'],
  ['c6', 'Pix recebido Empresa', 10, 'pix', 'income'],
  ['banco_do_brasil', 'Pix enviado Empresa', 10, 'pix', 'unclassified'],
  ['alelo', 'Crédito desconhecido', 10, 'other', 'unclassified'],
  ['alelo', 'Seu benefício caiu', 10, 'benefit', 'income'],
  ['c6', 'Dinheiro reservado', -10, 'other', 'expense'],
] as const)('recognizes %s %s', (bank, description, amount, kind, transactionType) => {
  expect(recognizeMovement(bank, { description, amount })).toMatchObject({ kind, transactionType });
});

it('uses specific merchant names and avoids guessing marketplace or payment processor purchases', () => {
  const classify = (party: string) =>
    recognizeMovement('mercado_pago', {
      description: 'Pagamento com QR Pix ' + party,
      amount: -500,
    });
  expect(classify('iFood.com Agência de Restaurantes Online S.A.').brand).toBe('ifood');
  expect(classify('Uber do Brasil Tecnologia Ltda').categories).toContain('Transporte');
  expect(classify('Supermercado Local').categories[0]).toBe('Mercado');
  for (const name of ['Mercado Livre', 'Mercado Pago', 'EBANX LTDA', 'Uberlandia', 'Google Souza'])
    expect(classify(name).categories).toEqual([]);
  expect(
    recognizeMovement('mercado_pago', {
      description: 'Pix recebido Supermercado Local',
      amount: 100,
    }).categories,
  ).toEqual([]);
});
