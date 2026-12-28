import { CardInvoiceImportsService } from '../services/card-invoice-imports.service.js';
import { CardInvoiceImportsRepository } from '../repositories/card-invoice-imports.repository.js';
import { FinancialCryptoService } from '../../../core/crypto/financial-crypto.js';
import type { Configuration } from '../../../core/config/index.js';
import { ImportsService } from '../../imports/services/imports.service.js';
import { ImportsRepository } from '../../imports/repositories/imports.repository.js';
import { ImportReconciliationService } from '../../imports/services/import-reconciliation.service.js';
import { ImportReconciliationRepository } from '../../imports/repositories/import-reconciliation.repository.js';
import { CardsService } from '../services/cards.service.js';
import { CardsRepository } from '../repositories/cards.repository.js';
import { WealthService } from '../../wealth/services/wealth.service.js';
import { WealthRepository } from '../../wealth/repositories/wealth.repository.js';
import { firstBillMonth, billCalendar, splitInstallments } from '../services/card-calendar.js';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { TestDatabase } from '../../../../test/database-harness.js';
import { AccountsRepository } from '../../accounts/repositories/accounts.repository.js';
import { AccountsService } from '../../accounts/services/accounts.service.js';
import { BalanceBasisRepository } from '../../accounts/repositories/balance-basis.repository.js';
import { BalanceBasisService } from '../../accounts/services/balance-basis.service.js';
import { CategoriesRepository } from '../../categories/repositories/categories.repository.js';
import { CategoriesService } from '../../categories/services/categories.service.js';
import { CounterpartiesRepository } from '../../counterparties/repositories/counterparties.repository.js';
import { CounterpartiesService } from '../../counterparties/services/counterparties.service.js';
import { LedgerRepository } from '../../ledger/repositories/ledger.repository.js';
import { LedgerService } from '../../ledger/services/ledger.service.js';
import { IdempotencyService } from '../../ledger/services/idempotency.service.js';
import { CommitmentsService } from '../../planning/services/commitments.service.js';
import { CommitmentsRepository } from '../../planning/repositories/commitments.repository.js';
import { DataExportService } from '../../data-export/services/data-export.service.js';
import { RestoreRepository } from '../../data-export/repositories/restore.repository.js';
import { PlanningService } from '../../planning/services/planning.service.js';
import { PlanningRepository } from '../../planning/repositories/planning.repository.js';
const db = new TestDatabase();
const accounts = new AccountsService(new AccountsRepository(db.service));
const basis = new BalanceBasisService(new BalanceBasisRepository(db.service));
const categories = new CategoriesService(new CategoriesRepository(db.service));
const parties = new CounterpartiesService(
  new CounterpartiesRepository(db.service),
  accounts,
  categories,
);
const receipts = new IdempotencyService(db.service);
const ledger = new LedgerService(
  new LedgerRepository(db.service),
  accounts,
  categories,
  receipts,
  parties,
  basis,
);
const cards = new CardsService(
  new CardsRepository(db.service),
  accounts,
  categories,
  accounts,
  ledger,
  receipts,
);
const wealth = new WealthService(
  new WealthRepository(db.service),
  accounts,
  accounts,
  ledger,
  receipts,
  basis,
);
const commitments = new CommitmentsService(
  new CommitmentsRepository(db.service),
  accounts,
  categories,
  ledger,
  ledger,
  receipts,
  cards,
);
const backup = new DataExportService(
  accounts,
  categories,
  ledger,
  receipts,
  new RestoreRepository(db.service),
  new PlanningService(new PlanningRepository(db.service), categories, ledger, accounts),
  parties,
  basis,
  commitments,
  cards,
  wealth,
);
const run = <T>(fn: () => Promise<T>) => db.forUser(db.user, fn);
beforeAll(async () => {
  await db.initialize();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-15T15:00:00Z'));
});
afterAll(async () => {
  vi.useRealTimers();
  await db.close();
});
const account = (name: string, institution = 'mercado_pago', type = 'checking') =>
  run(() =>
    accounts.create({ name, institution, type, openingBalance: 100000, openingDate: '2026-01-01' }),
  );
const makeCard = async (name: string) => {
  const bank = await account(name + ' bank');
  const card = await run(() =>
    cards.create(
      { name, paymentAccountId: bank.id, closingDay: 10, dueDay: 20, limit: 200000 },
      randomUUID(),
    ),
  );
  return { bank, card };
};
const currentCard = async (id: string) =>
  (await run(() => cards.summary())).cards.find((c) => c.id === id)!;
it('registers the new card name as a linked payment counterparty', async () => {
  const { card } = await makeCard('Cartão de teste do vínculo');
  const rows = await run(() =>
    db.service.query('SELECT name FROM wallet.counterparties WHERE payment_card_id=$1', [card.id]),
  );
  expect(rows).toEqual([{ name: card.name }]);
});
const purchase = (
  cardId: string,
  version: number,
  amount = 10000,
  installments = 3,
  categoryId?: string,
) =>
  run(() =>
    cards.purchase(
      cardId,
      {
        description: 'Compra de teste',
        purchaseDate: '2026-11-05',
        amount,
        installments,
        categoryId,
      },
      String(version),
      randomUUID(),
    ),
  );
const makeHolding = async (name: string, capital = 80000, marketValue = 90000) =>
  run(() =>
    wealth.create(
      {
        name,
        provider: 'Custódia manual',
        productType: 'fixed_income',
        capital,
        marketValue,
        valuationDate: '2026-11-01',
      },
      randomUUID(),
    ),
  );
const holding = async (id: string) =>
  (await run(() => wealth.summary())).holdings.find((h) => h.id === id)!;

it('assigns card cycles across closing days, year boundaries and short months without losing cents', () => {
  expect(firstBillMonth('2026-11-09', 10, 20)).toBe('2026-11');
  expect(firstBillMonth('2026-11-10', 10, 20)).toBe('2026-12');
  expect(firstBillMonth('2026-12-25', 25, 1)).toBe('2027-02');
  expect(billCalendar('2027-03', 31, 10)).toEqual({
    closingDate: '2027-02-28',
    dueDate: '2027-03-10',
  });
  expect(splitInstallments(10000, 3)).toEqual([3334, 3333, 3333]);
  expect(() => splitInstallments(2, 3)).toThrow();
});
it('posts installments once and keeps credit debt out of cash while planning counts only each bill month', async () => {
  const { card, bank } = await makeCard('Installments');
  const cat = await run(() =>
    categories.save({ name: 'Unique card expense', type: 'expense', color: '#f28a97' }),
  );
  const key = randomUUID();
  const payload = {
    description: 'Parcelada',
    purchaseDate: '2026-11-05',
    amount: 10000,
    installments: 3,
    categoryId: cat.id,
  };
  const p = await run(() => cards.purchase(card.id, payload, '1', key));
  expect(await run(() => cards.purchase(card.id, payload, '1', key))).toEqual(p);
  const c = await currentCard(card.id);
  expect(c).toMatchObject({ debt: 10000, availableLimit: 190000 });
  expect(c.bills.map((b) => b.total)).toEqual([3334, 3333, 3333]);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(100000);
  const plan = await run(() =>
    new PlanningService(
      new PlanningRepository(db.service),
      categories,
      ledger,
      accounts,
      cards,
    ).summary('2026-11'),
  );
  expect(plan.lines.find((l) => l.categoryId === cat.id)?.actual).toBe(0);
  expect(
    plan.cardBills?.find((b) => b.cardId === card.id && b.billMonth === '2026-11'),
  ).toMatchObject({ planned: 3334, paid: 0, included: true });
  const projection = await run(() => commitments.summary('2026-11'));
  expect(projection.projection.find((a) => a.accountId === bank.id)).toMatchObject({
    expense: 3334,
    projected: 96666,
  });
  expect(projection.projection.some((a) => a.accountId === card.accountId)).toBe(false);
});
it('supports partial/full payments without counting the bill a second time and rejects overpayment', async () => {
  const { card, bank } = await makeCard('Payments');
  await purchase(card.id, 1, 10000, 1);
  let c = await currentCard(card.id);
  const before = await run(() => ledger.summary('2026-11-01', '2026-12-01'));
  const payload = { mode: 'create' as const, accountId: bank.id, date: '2026-11-15', amount: 2500 };
  const key = randomUUID();
  const payment = await run(() => cards.pay(card.id, '2026-11', payload, String(c.version), key));
  await run(() => cards.pay(card.id, '2026-11', payload, String(c.version), key));
  c = await currentCard(card.id);
  expect(c.bills[0]).toMatchObject({ paid: 2500, remaining: 7500 });
  expect((await run(() => accounts.find(bank.id))).balance).toBe(97500);
  expect((await run(() => ledger.summary('2026-11-01', '2026-12-01'))).expense).toBe(
    before.expense,
  );
  await expect(
    run(() =>
      cards.pay(card.id, '2026-11', { ...payload, amount: 7501 }, String(c.version), randomUUID()),
    ),
  ).rejects.toThrow('valor pendente');
  await run(() =>
    cards.pay(card.id, '2026-11', { ...payload, amount: 7500 }, String(c.version), randomUUID()),
  );
  expect((await currentCard(card.id)).debt).toBe(0);
  c = await currentCard(card.id);
  await run(() => cards.undoPayment(card.id, payment.id, String(c.version), randomUUID()));
  expect((await run(() => accounts.find(bank.id))).balance).toBe(92500);
  expect((await currentCard(card.id)).debt).toBe(2500);
});
it('links an imported debit while preserving its fact and supports correcting the assignment', async () => {
  const { card, bank } = await makeCard('Link bank debit');
  await purchase(card.id, 1, 5000, 1);
  const entry = await run(() =>
    ledger.create({
      accountId: bank.id,
      description: 'Pagamento já importado',
      amount: -5000,
      transactionDate: '2026-11-12',
      transactionType: 'expense',
    }),
  );
  let c = await currentCard(card.id);
  const bankBefore = (await run(() => accounts.find(bank.id))).balance;
  const payment = await run(() =>
    cards.pay(
      card.id,
      '2026-11',
      {
        mode: 'link',
        accountId: bank.id,
        date: '2026-11-12',
        amount: 5000,
        transactionId: entry.id,
        transactionVersion: 1,
      },
      String(c.version),
      randomUUID(),
    ),
  );
  expect((await run(() => accounts.find(bank.id))).balance).toBe(bankBefore);
  expect(await run(() => ledger.find(entry.id))).toMatchObject({
    transactionType: 'transfer',
    managedKind: 'card',
  });
  c = await currentCard(card.id);
  await run(() => cards.undoPayment(card.id, payment.id, String(c.version), randomUUID()));
  expect(await run(() => ledger.find(entry.id))).toMatchObject({
    amount: -5000,
    transactionType: 'expense',
    managedKind: null,
    transferGroupId: null,
  });
  expect((await run(() => accounts.find(bank.id))).balance).toBe(bankBefore);
  c = await currentCard(card.id);
  const t = await run(() => ledger.find(entry.id));
  await run(() =>
    cards.pay(
      card.id,
      '2026-11',
      {
        mode: 'link',
        accountId: bank.id,
        date: '2026-11-12',
        amount: 5000,
        transactionId: entry.id,
        transactionVersion: t.version,
      },
      String(c.version),
      randomUUID(),
    ),
  );
  expect((await currentCard(card.id)).debt).toBe(0);
});
it('prevents public edits, direct managed postings and conflicting commitment claims', async () => {
  const { card, bank } = await makeCard('Protected');
  await purchase(card.id, 1, 6000, 1);
  const entry = (await run(() => ledger.exportRecords())).find(
    (t) => t.accountId === card.accountId,
  )!;
  await expect(
    run(() =>
      ledger.create({
        accountId: card.accountId,
        description: 'Bypass',
        amount: -100,
        transactionDate: '2026-11-15',
        transactionType: 'expense',
      }),
    ),
  ).rejects.toThrow('módulo');
  await expect(run(() => ledger.reverse(entry.id, String(entry.version)))).rejects.toThrow(
    'módulo',
  );
  const debit = await run(() =>
    ledger.create({
      accountId: bank.id,
      description: 'Claimed',
      amount: -6000,
      transactionDate: '2026-11-10',
      transactionType: 'expense',
    }),
  );
  const obligation = await run(() =>
    commitments.create(
      {
        accountId: bank.id,
        description: 'Same bill',
        amount: 6000,
        transactionType: 'expense',
        frequency: 'once',
        startDate: '2026-11-10',
      },
      randomUUID(),
    ),
  );
  await run(() =>
    commitments.resolve(
      obligation.id,
      '2026-11-10',
      { action: 'link', transactionId: debit.id, transactionVersion: 1 },
      '1',
      randomUUID(),
    ),
  );
  const c = await currentCard(card.id);
  await expect(
    run(() =>
      cards.pay(
        card.id,
        '2026-11',
        {
          mode: 'link',
          accountId: bank.id,
          date: '2026-11-10',
          amount: 6000,
          transactionId: debit.id,
          transactionVersion: 1,
        },
        String(c.version),
        randomUUID(),
      ),
    ),
  ).rejects.toThrow('vinculado');
});
it('preserves established bill dates when settings change and cancels only unpaid purchases', async () => {
  const { card } = await makeCard('Settings');
  const p = await purchase(card.id, 1, 3000, 1);
  let c = await currentCard(card.id);
  await run(() =>
    cards.update(
      card.id,
      {
        name: card.name,
        paymentAccountId: card.paymentAccountId,
        closingDay: 12,
        dueDay: 25,
        limit: card.limit,
      },
      String(c.version),
    ),
  );
  c = await currentCard(card.id);
  expect(c.bills[0].dueDate).toBe('2026-11-20');
  await run(() => cards.cancelPurchase(card.id, p.id, String(c.version), randomUUID()));
  expect((await currentCard(card.id)).debt).toBe(0);
});
it('records prior debt without manufacturing spending and carries refunds as credit into later bills', async () => {
  const { card, bank } = await makeCard('Refunds');
  const initialSummary = await run(() => ledger.summary('2026-11-01', '2026-12-01'));
  await run(() => cards.opening(card.id, '2026-10', 1000, '1', randomUUID()));
  expect((await run(() => ledger.summary('2026-11-01', '2026-12-01'))).expense).toBe(
    initialSummary.expense,
  );
  let c = await currentCard(card.id);
  await purchase(card.id, c.version, 10000, 1);
  c = await currentCard(card.id);
  await run(() =>
    cards.pay(
      card.id,
      '2026-11',
      { mode: 'create', accountId: bank.id, date: '2026-11-15', amount: 10000 },
      String(c.version),
      randomUUID(),
    ),
  );
  c = await currentCard(card.id);
  const original = c.bills.find((b) => b.month === '2026-11')!.entries[0];
  await run(() =>
    cards.refund(
      card.id,
      { entryId: original.id, billMonth: '2026-11', amount: 10000 },
      String(c.version),
      randomUUID(),
    ),
  );
  c = await currentCard(card.id);
  await run(() =>
    cards.purchase(
      card.id,
      { description: 'Next bill', purchaseDate: '2026-11-15', amount: 5000, installments: 1 },
      String(c.version),
      randomUUID(),
    ),
  );
  c = await currentCard(card.id);
  expect(c.bills.find((b) => b.month === '2026-12')!.remaining).toBe(0);
  expect(c.credit).toBe(4000);
});
it('opens existing investments without charging cash and keeps transfers, valuation and realized profit separate', async () => {
  const bank = await account('Portfolio bank');
  const h = await makeHolding('CDB');
  const start = await run(() => wealth.summary());
  const key = randomUUID();
  const input = {
    kind: 'contribution' as const,
    date: '2026-11-15',
    amount: 10000,
    accountId: bank.id,
  };
  await run(() => wealth.operate(h.id, input, '1', key));
  await run(() => wealth.operate(h.id, input, '1', key));
  let current = await holding(h.id);
  expect(current).toMatchObject({
    capital: 90000,
    marketValue: 100000,
    valuationMethod: 'flow_estimate',
  });
  expect((await run(() => wealth.summary())).netWorth).toBe(start.netWorth);
  await run(() =>
    wealth.operate(
      h.id,
      { kind: 'valuation', date: '2026-11-15', marketValue: 120000 },
      String(current.version),
      randomUUID(),
    ),
  );
  current = await holding(h.id);
  expect(current.unrealized).toBe(30000);
  await run(() =>
    wealth.operate(
      h.id,
      {
        kind: 'redemption',
        date: '2026-11-15',
        amount: 50000,
        capitalRemoved: 40000,
        marketValue: 70000,
        accountId: bank.id,
      },
      String(current.version),
      randomUUID(),
    ),
  );
  current = await holding(h.id);
  expect(current).toMatchObject({
    capital: 50000,
    marketValue: 70000,
    realized: 10000,
    unrealized: 20000,
    totalResult: 30000,
  });
  expect((await run(() => accounts.find(bank.id))).balance).toBe(140000);
  expect((await run(() => accounts.find(h.accountId))).balance).toBe(50000);
  const prior = await run(() => wealth.summary());
  await run(() =>
    wealth.operate(
      h.id,
      { kind: 'income', date: '2026-11-15', amount: 5000, accountId: bank.id },
      String(current.version),
      randomUUID(),
    ),
  );
  expect((await run(() => wealth.summary())).netWorth).toBe(prior.netWorth + 5000);
});
it('undoes investment events in order and preserves existing bank facts when unlinking', async () => {
  const bank = await account('Undo portfolio');
  const h = await makeHolding('Fund', 10000, 10000);
  const initial = await run(() => wealth.summary());
  await run(() =>
    wealth.operate(
      h.id,
      { kind: 'contribution', date: '2026-11-15', amount: 1000, accountId: bank.id },
      '1',
      randomUUID(),
    ),
  );
  let c = await holding(h.id);
  await run(() =>
    wealth.operate(
      h.id,
      { kind: 'valuation', date: '2026-11-15', marketValue: 12000 },
      String(c.version),
      randomUUID(),
    ),
  );
  c = await holding(h.id);
  await run(() => wealth.undo(h.id, String(c.version), randomUUID()));
  c = await holding(h.id);
  expect(c.marketValue).toBe(11000);
  await run(() => wealth.undo(h.id, String(c.version), randomUUID()));
  expect((await holding(h.id)).capital).toBe(10000);
  expect((await run(() => wealth.summary())).netWorth).toBe(initial.netWorth);
  const income = await run(() =>
    ledger.create({
      accountId: bank.id,
      amount: 500,
      description: 'Income imported',
      transactionDate: '2026-11-15',
      transactionType: 'income',
    }),
  );
  c = await holding(h.id);
  await run(() =>
    wealth.operate(
      h.id,
      {
        kind: 'income',
        date: '2026-11-15',
        amount: 500,
        accountId: bank.id,
        transactionId: income.id,
        transactionVersion: 1,
      },
      String(c.version),
      randomUUID(),
    ),
  );
  c = await holding(h.id);
  await run(() => wealth.undo(h.id, String(c.version), randomUUID()));
  expect(await run(() => ledger.find(income.id))).toMatchObject({
    amount: 500,
    transactionType: 'income',
    managedKind: null,
  });
});
it('links redemption receipts and records only their gain as income', async () => {
  const bank = await account('Redemption linked');
  const h = await makeHolding('ETF', 10000, 12000);
  const receipt = await run(() =>
    ledger.create({
      accountId: bank.id,
      amount: 6000,
      description: 'Resgate importado',
      transactionDate: '2026-11-15',
      transactionType: 'income',
    }),
  );
  await run(() =>
    wealth.operate(
      h.id,
      {
        kind: 'redemption',
        date: '2026-11-15',
        amount: 6000,
        capitalRemoved: 5000,
        marketValue: 6000,
        accountId: bank.id,
        transactionId: receipt.id,
        transactionVersion: 1,
      },
      '1',
      randomUUID(),
    ),
  );
  expect(await run(() => ledger.find(receipt.id))).toMatchObject({
    transactionType: 'transfer',
    amount: 6000,
  });
  expect((await holding(h.id)).realized).toBe(1000);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(106000);
});
it('corrects invested capital without inventing income or moving bank money', async () => {
  const h = await makeHolding('Capital correction', 10000, 12000);
  const prior = await run(() => ledger.summary('2026-11-01', '2026-12-01'));
  await run(() =>
    wealth.operate(
      h.id,
      {
        kind: 'capital',
        date: '2026-11-15',
        capital: 8000,
        reason: 'Capital inicial informado incorretamente',
      },
      '1',
      randomUUID(),
    ),
  );
  expect((await holding(h.id)).unrealized).toBe(4000);
  expect((await run(() => accounts.find(h.accountId))).balance).toBe(8000);
  expect(await run(() => ledger.summary('2026-11-01', '2026-12-01'))).toEqual(prior);
  const c = await holding(h.id);
  await run(() => wealth.undo(h.id, String(c.version), randomUUID()));
  expect((await run(() => accounts.find(h.accountId))).balance).toBe(10000);
});
it('consolidates assets and debt once, excludes benefits, and saves reproducible net-worth snapshots', async () => {
  const prior = await run(() => wealth.summary());
  await account('Alelo excluded', 'alelo', 'benefit_food');
  expect((await run(() => wealth.summary())).netWorth).toBe(prior.netWorth);
  const home = await run(() =>
    wealth.saveItem(
      {
        name: 'Moto',
        kind: 'asset',
        value: 200000,
        valuationDate: '2026-11-15',
        notes: 'Valor estimado',
      },
      undefined,
      undefined,
      randomUUID(),
    ),
  );
  await run(() =>
    wealth.saveItem(
      {
        name: 'Saldo de financiamento',
        kind: 'debt',
        value: 50000,
        valuationDate: '2026-11-15',
        notes: '',
      },
      undefined,
      undefined,
      randomUUID(),
    ),
  );
  const s = await run(() => wealth.summary());
  expect(s.netWorth).toBe(prior.netWorth + 150000);
  const key = randomUUID();
  const snap = await run(() => wealth.capture(key));
  expect(await run(() => wealth.capture(key))).toEqual(snap);
  expect(snap.data.netWorth).toBe(s.netWorth);
  await run(() =>
    wealth.saveItem({ ...home, archived: true }, home.id, String(home.version), randomUUID()),
  );
});
it('round-trips cards, positions, liabilities, claims and historical undo pointers in v11 without duplicating money', async () => {
  const source = await run(() => backup.backup());
  expect(source.version).toBe(13);
  const financialState = async () => {
    const worth = await wealth.summary();
    const cardsState = await cards.summary('2026-11');
    const pending = await commitments.summary('2026-11');
    const plan = await new PlanningService(
      new PlanningRepository(db.service),
      categories,
      ledger,
      accounts,
    ).summary('2026-11');
    return {
      accounts: (await accounts.list())
        .map((a) => ({ name: a.name, balance: a.balance }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      cards: cardsState.cards
        .map((c) => ({
          name: c.name,
          debt: c.debt,
          credit: c.credit,
          availableLimit: c.availableLimit,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      worth: { assets: worth.assets, liabilities: worth.liabilities, netWorth: worth.netWorth },
      forecast: pending.projection
        .map((a) => ({
          name: a.name,
          balance: a.balance,
          income: a.income,
          expense: a.expense,
          projected: a.projected,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      planning: plan.totals,
    };
  };
  const expected = await run(financialState);
  await db.forUser(db.other, async () => {
    const draft = await backup.preview(source);
    await backup.confirm(draft.id);
    const restored = await backup.backup();
    expect(restored.cards!.cards.length).toBe(source.cards!.cards.length);
    expect(restored.wealth!.holdings.length).toBe(source.wealth!.holdings.length);
    expect(await financialState()).toEqual(expected);
    const repeated = await backup.preview(source);
    await backup.confirm(repeated.id);
    expect(await financialState()).toEqual(expected);
    expect((await backup.backup()).transactions).toHaveLength(source.transactions.length);
    expect(
      restored.accounts.every(
        (account) => !source.accounts.some((original) => original.id === account.id),
      ),
    ).toBe(true);
  });
});

it('keeps managed capital corrections scalar and requires chronological position changes', async () => {
  const bank = await account('After capital correction');
  const h = await makeHolding('Book correction', 10000, 12000);
  await run(() =>
    wealth.operate(
      h.id,
      { kind: 'capital', date: '2026-11-15', capital: 8000, reason: 'Capital corrigido' },
      '1',
      randomUUID(),
    ),
  );
  let c = await holding(h.id);
  await expect(
    run(() =>
      wealth.operate(
        h.id,
        { kind: 'contribution', date: '2026-11-14', amount: 1000, accountId: bank.id },
        String(c.version),
        randomUUID(),
      ),
    ),
  ).rejects.toThrow('última avaliação');
  await run(() =>
    wealth.operate(
      h.id,
      { kind: 'contribution', date: '2026-11-15', amount: 1000, accountId: bank.id },
      String(c.version),
      randomUUID(),
    ),
  );
  c = await holding(h.id);
  expect(c.capital).toBe(9000);
  expect((await run(() => accounts.find(h.accountId))).balance).toBe(9000);
  const payload = await run(() => backup.backup());
  await expect(run(() => backup.preview(payload))).resolves.toHaveProperty('id');
});
it('isolates managed modules across owners/spaces and cascades the new records through workspace trash', async () => {
  const original = (await run(() => cards.summary())).cards[0];
  await expect(
    db.forUser(db.other, () =>
      cards.update(
        original.id,
        {
          name: 'Foreign',
          paymentAccountId: original.paymentAccountId,
          closingDay: 1,
          dueDay: 10,
          limit: 100,
        },
        String(original.version),
      ),
    ),
  ).rejects.toThrow('não encontrado');
  const space = (
    await db.engine.query<{ id: string }>(
      "INSERT INTO wallet.workspaces(user_id,name) VALUES($1,'Managed isolated') RETURNING id",
      [db.user],
    )
  ).rows[0].id;
  await db.forUser(
    db.user,
    async () => {
      expect((await cards.summary()).cards).toHaveLength(0);
      const bank = await accounts.create({
        name: 'Managed bank',
        institution: 'mercado_pago',
        type: 'checking',
      });
      const c = await cards.create(
        {
          name: 'Disposable card',
          paymentAccountId: bank.id,
          closingDay: 10,
          dueDay: 20,
          limit: 10000,
        },
        randomUUID(),
      );
      await cards.purchase(
        c.id,
        { description: 'Scoped', purchaseDate: '2026-11-01', amount: 1000, installments: 2 },
        '1',
        randomUUID(),
      );
      const h = await wealth.create(
        {
          name: 'Disposable holding',
          provider: '',
          productType: 'other',
          capital: 0,
          marketValue: 0,
          valuationDate: '2026-11-01',
        },
        randomUUID(),
      );
      await wealth.operate(
        h.id,
        { kind: 'contribution', date: '2026-11-15', amount: 1000, accountId: bank.id },
        '1',
        randomUUID(),
      );
    },
    false,
    space,
  );
  await db.engine.query(
    "UPDATE wallet.workspaces SET deleted_at=clock_timestamp()-interval '8 days' WHERE id=$1",
    [space],
  );
  await db.engine.query('SELECT wallet.purge_expired_workspaces($1)', [db.user]);
  for (const table of [
    'credit_cards',
    'card_purchases',
    'investment_holdings',
    'investment_events',
    'transaction_claims',
  ])
    expect(
      (await db.engine.query(`SELECT 1 FROM wallet.${table} WHERE workspace_id=$1`, [space])).rows,
    ).toHaveLength(0);
});
it('rolls back transfers and profit records when a redemption or valuation is invalid', async () => {
  const bank = await account('Atomic portfolio');
  const h = await makeHolding('Atomic holding', 1000, 1000);
  const before = await run(() => ledger.exportRecords());
  await expect(
    run(() =>
      wealth.operate(
        h.id,
        {
          kind: 'redemption',
          date: '2026-11-15',
          amount: 2000,
          capitalRemoved: 1000,
          accountId: bank.id,
        },
        '1',
        randomUUID(),
      ),
    ),
  ).rejects.toThrow('intervalo');
  expect(await run(() => ledger.exportRecords())).toEqual(before);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(100000);
});

it('links historical capital already included in a current position without adding it again', async () => {
  const bank = await account('Historical contribution');
  const debit = await run(() =>
    ledger.create({
      accountId: bank.id,
      description: 'Aporte antigo no extrato',
      amount: -3000,
      transactionDate: '2026-10-10',
      transactionType: 'expense',
    }),
  );
  const h = await makeHolding('Existing position', 10000, 12000);
  const before = await run(() => wealth.summary());
  await run(() =>
    wealth.operate(
      h.id,
      {
        kind: 'contribution',
        date: '2026-10-10',
        amount: 3000,
        accountId: bank.id,
        transactionId: debit.id,
        transactionVersion: 1,
        includedInPosition: true,
      },
      '1',
      randomUUID(),
    ),
  );
  let c = await holding(h.id);
  expect(c).toMatchObject({ capital: 10000, marketValue: 12000, valuationDate: '2026-11-01' });
  expect((await run(() => wealth.summary())).netWorth).toBe(before.netWorth);
  expect((await run(() => accounts.find(h.accountId))).balance).toBe(10000);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(97000);
  await run(() => wealth.undo(h.id, String(c.version), randomUUID()));
  c = await holding(h.id);
  expect(c.capital).toBe(10000);
  expect((await run(() => accounts.find(h.accountId))).balance).toBe(10000);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(97000);
});

it('tracks the net investment income when a bank receipt later has a linked refund', async () => {
  const bank = await account('Income refund bank');
  const h = await makeHolding('Income refund holding', 1000, 1000);
  await run(() =>
    wealth.operate(
      h.id,
      { kind: 'income', date: '2026-11-15', amount: 500, accountId: bank.id },
      '1',
      randomUUID(),
    ),
  );
  const e = (await holding(h.id)).events.find((e) => e.kind === 'income')!;
  await run(() =>
    ledger.create({
      accountId: bank.id,
      amount: -200,
      description: 'Devolução do rendimento',
      transactionDate: '2026-11-15',
      transactionType: 'income',
      refundOfId: e.resultId,
      categoryId: null,
    }),
  );
  expect((await holding(h.id)).realized).toBe(300);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(100300);
  await expect(run(async () => backup.preview(await backup.backup()))).resolves.toHaveProperty(
    'id',
  );
});

it('protects even empty managed accounts from conversion through the bank-account editor', async () => {
  const { card } = await makeCard('Empty protected card');
  const h = await makeHolding('Existing protected capital', 1000, 1000);
  for (const id of [card.accountId, h.accountId]) {
    const a = await run(() => accounts.find(id));
    await expect(
      run(() =>
        accounts.update(
          id,
          { name: 'Bypass', institution: 'mercado_pago', type: 'checking', openingBalance: 999999 },
          String(a.version),
        ),
      ),
    ).rejects.toThrow('módulo');
    expect((await run(() => accounts.find(id))).type).toBe(a.type);
  }
});

it('keeps multiple prior debts and links an unclassified debit without charging cash twice, then restores its type', async () => {
  const { card, bank } = await makeCard('Multiple prior debts');
  await run(() => cards.opening(card.id, '2026-10', 3000, '1', randomUUID()));
  let c = await currentCard(card.id);
  await run(() => cards.opening(card.id, '2026-11', 4000, String(c.version), randomUUID()));
  c = await currentCard(card.id);
  await run(() => cards.opening(card.id, '2026-11', 1000, String(c.version), randomUUID()));
  c = await currentCard(card.id);
  expect(c.bills.find((b) => b.month === '2026-11')?.remaining).toBe(5000);
  const debit = await run(() =>
    ledger.create(
      {
        accountId: bank.id,
        amount: -5000,
        transactionDate: '2026-11-12',
        description: 'Card bill from statement',
        transactionType: 'unclassified',
      },
      true,
    ),
  );
  const bankBalance = (await run(() => accounts.find(bank.id))).balance;
  const candidates = await run(() =>
    cards.candidates(card.id, bank.id, '2026-11-01', '2026-11-15'),
  );
  expect(candidates.some((t) => t.id === debit.id)).toBe(true);
  const payment = await run(() =>
    cards.pay(
      card.id,
      '2026-11',
      {
        mode: 'link',
        accountId: bank.id,
        date: '2026-11-12',
        amount: 5000,
        transactionId: debit.id,
        transactionVersion: debit.version,
      },
      String(c.version),
      randomUUID(),
    ),
  );
  expect((await run(() => accounts.find(bank.id))).balance).toBe(bankBalance);
  expect((await currentCard(card.id)).bills.find((b) => b.month === '2026-11')?.remaining).toBe(0);
  expect(await run(() => ledger.find(debit.id))).toMatchObject({
    cardPayment: { cardId: card.id, billMonth: '2026-11' },
    transactionType: 'transfer',
  });
  const exported = await run(() => backup.backup());
  const tampered = { ...exported, version: 10 };
  await expect(run(() => backup.preview(tampered))).rejects.toThrow();
  await db.forUser(db.other, async () => {
    const draft = await backup.preview(exported);
    await backup.confirm(draft.id);
    const restored = (await cards.summary('2026-11')).cards.find((r) => r.name === card.name)!;
    const saved = (await backup.backup()).cards!.payments.find(
      (p) => p.cardId === restored.id && !p.voided,
    )!;
    expect(saved.originalDebit?.transactionType).toBe('unclassified');
    await cards.undoPayment(restored.id, saved.id, String(restored.version), randomUUID());
    expect(await ledger.find(saved.debitId!)).toMatchObject({
      transactionType: 'unclassified',
      amount: -5000,
      cardPayment: null,
    });
  });
  c = await currentCard(card.id);
  await run(() => cards.undoPayment(card.id, payment.id, String(c.version), randomUUID()));
  expect(await run(() => ledger.find(debit.id))).toMatchObject({
    transactionType: 'unclassified',
    cardPayment: null,
    amount: -5000,
  });
  expect((await run(() => accounts.find(bank.id))).balance).toBe(bankBalance);
});

it('plans invoices by default, accepts payments from different accounts and preserves monthly selections in backups', async () => {
  const planService = new PlanningService(
    new PlanningRepository(db.service),
    categories,
    ledger,
    accounts,
    cards,
  );
  const bankA = await account('Invoice payment A');
  const bankB = await account('Invoice payment B');
  const card = await run(() =>
    cards.create(
      { name: 'Free funding invoice', closingDay: 10, dueDay: 20, limit: 100000 },
      randomUUID(),
    ),
  );
  expect(card.paymentAccountId).toBeNull();
  const cat = (await run(() => categories.list())).find((c) => c.type === 'expense')!;
  await purchase(card.id, 1, 12000, 1, cat.id);
  const initial = await run(() => planService.summary('2026-11'));
  const initialRow = initial.cardBills!.find((b) => b.cardId === card.id)!;
  expect(initialRow).toMatchObject({ included: true, planned: 12000, paid: 0, remaining: 12000 });
  expect(
    (await run(() => ledger.planningActuals('2026-11-01', '2026-12-01'))).find(
      (r) => r.categoryId === cat.id,
    )?.amount,
  ).toBeLessThan(0);
  const bankBefore = (await run(() => accounts.find(bankA.id))).balance;
  let c = await currentCard(card.id);
  const key = randomUUID();
  const command = {
    accountId: bankA.id,
    date: '2026-11-15',
    amount: 4000,
    description: 'Pagamento parcial na transação',
  };
  const first = await run(() =>
    cards.payTransaction(card.id, '2026-11', command, String(c.version), key),
  );
  expect(first.debitId).toBeTruthy();
  expect(
    await run(() => cards.payTransaction(card.id, '2026-11', command, String(c.version), key)),
  ).toEqual(first);
  expect((await run(() => accounts.find(bankA.id))).balance).toBe(bankBefore - 4000);
  const debit = await run(() =>
    ledger.create({
      accountId: bankB.id,
      amount: -3000,
      transactionDate: '2026-11-15',
      description: 'Outro pagamento',
      transactionType: 'expense',
      categoryId: cat.id,
    }),
  );
  const bankBBefore = (await run(() => accounts.find(bankB.id))).balance;
  c = await currentCard(card.id);
  const second = await run(() =>
    cards.payTransaction(
      card.id,
      '2026-11',
      {
        accountId: bankB.id,
        date: '2026-11-15',
        amount: 3000,
        description: 'Outro pagamento',
        transactionId: debit.id,
        transactionVersion: debit.version,
      },
      String(c.version),
      randomUUID(),
    ),
  );
  expect((await run(() => accounts.find(bankB.id))).balance).toBe(bankBBefore);
  const paid = await run(() => planService.summary('2026-11'));
  expect(paid.cardBills!.find((b) => b.cardId === card.id)).toMatchObject({
    paid: 7000,
    remaining: 5000,
  });
  expect(paid.totals.actualExpense - initial.totals.actualExpense).toBe(7000);
  const disabled = await run(() =>
    planService.save('2026-11', {
      version: paid.version,
      notes: '',
      contribution: null,
      lines: [],
      cardPlans: [{ accountId: card.accountId, billMonth: '2026-11', included: false }],
    }),
  );
  expect(disabled.cardBills!.find((b) => b.cardId === card.id)?.included).toBe(false);
  expect(disabled.totals.actualExpense).toBe(paid.totals.actualExpense);
  const enabled = await run(() =>
    planService.save('2026-11', {
      version: disabled.version,
      notes: '',
      contribution: null,
      lines: [],
      cardPlans: [
        { accountId: card.accountId, billMonth: '2026-11', included: true, planned: 15000 },
      ],
    }),
  );
  expect(enabled.cardBills!.find((b) => b.cardId === card.id)).toMatchObject({
    planned: 15000,
    automatic: false,
  });
  const copied = await run(() =>
    planService.copyPrevious('2026-12', { version: 0, sourceVersion: enabled.version }),
  );
  expect(copied.cardPlans).toContainEqual({
    accountId: card.accountId,
    billMonth: '2026-12',
    included: true,
    planned: null,
  });
  c = await currentCard(card.id);
  await run(() => cards.undoPayment(card.id, second.id, String(c.version), randomUUID()));
  expect(await run(() => ledger.find(debit.id))).toMatchObject({
    categoryId: cat.id,
    transactionType: 'expense',
    cardPayment: null,
  });
  const beforeReject = await run(() => accounts.find(bankA.id));
  c = await currentCard(card.id);
  await expect(
    run(() =>
      cards.payTransaction(
        card.id,
        '2026-11',
        { ...command, amount: 999999 },
        String(c.version),
        randomUUID(),
      ),
    ),
  ).rejects.toThrow('pendente');
  expect((await run(() => accounts.find(bankA.id))).balance).toBe(beforeReject.balance);
  const exported = await run(() => backup.backup());
  expect(exported.version).toBe(13);
  await db.forUser(db.other, async () => {
    const preview = await backup.preview(exported);
    await backup.confirm(preview.id);
    const restored = (await cards.summary('2026-11')).cards.find((r) => r.name === card.name)!;
    expect(restored.paymentAccountId).toBeNull();
    const restoredPlan = await planService.summary('2026-11');
    expect(restoredPlan.cardBills!.find((b) => b.cardId === restored.id)).toMatchObject({
      included: true,
      planned: 15000,
      paid: 4000,
    });
    expect(restoredPlan.cardPlans![0].accountId).not.toBe(card.accountId);
  });
});

function statementImports() {
  return new ImportsService(
    new ImportsRepository(db.service),
    accounts,
    ledger,
    receipts,
    categories,
    ledger,
    new ImportReconciliationService(new ImportReconciliationRepository(db.service)),
    parties,
    basis,
    cards,
  );
}

it('links existing neutral movements to a pocket without duplicating its reference balance', async () => {
  const bank = await account('Existing neutral movements');
  const pocket = await run(() => accounts.createPocket(bank.id, 'Reserva histórica'));
  const other = await account('Bank with another pocket');
  const foreign = await run(() => accounts.createPocket(other.id, 'Outra reserva'));
  const movement = (date: string, amount: number) =>
    run(() =>
      ledger.create(
        {
          accountId: bank.id,
          transactionDate: date,
          description: 'Movimento de reserva',
          amount,
          transactionType: 'transfer',
          sourceKind: 'account_statement',
        },
        true,
      ),
    );
  const earlier = await movement('2026-11-08', -20000);
  const coveredSameDay = await movement('2026-11-10', -5000);
  const openSameDay = await movement('2026-11-10', 3000);
  const later = await movement('2026-11-11', -4000);
  await run(() =>
    basis.correct(
      pocket.id,
      {
        expectedBalance: 0,
        targetBalance: 25000,
        reason: 'Saldo no banco',
      },
      '2026-11-10',
    ),
  );
  const balance = (await run(() => accounts.find(bank.id))).balance;
  const link = async (item: typeof earlier, coveredOnReferenceDate = false, key = randomUUID()) => {
    const current = await run(() => accounts.find(pocket.id));
    return run(() =>
      ledger.linkPocket(
        item.id,
        {
          pocketId: pocket.id,
          pocketVersion: current.version,
          coveredOnReferenceDate,
        },
        String(item.version),
        key,
      ),
    );
  };
  await expect(
    run(() =>
      ledger.linkPocket(
        earlier.id,
        {
          pocketId: foreign.id,
          pocketVersion: foreign.version,
          coveredOnReferenceDate: false,
        },
        String(earlier.version),
        randomUUID(),
      ),
    ),
  ).rejects.toThrow('cofrinho ativo desta conta');
  const linked = await link(earlier);
  expect(linked.transferGroupId).toBeTruthy();
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(25000);
  await link(coveredSameDay, true);
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(25000);
  await link(openSameDay);
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(22000);
  const current = await run(() => accounts.find(pocket.id));
  const input = {
    pocketId: pocket.id,
    pocketVersion: current.version,
    coveredOnReferenceDate: false,
  };
  const key = randomUUID();
  const laterLinked = await run(() =>
    ledger.linkPocket(later.id, input, String(later.version), key),
  );
  expect(await run(() => ledger.linkPocket(later.id, input, String(later.version), key))).toEqual(
    laterLinked,
  );
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(26000);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(balance);
  await expect(link(laterLinked)).rejects.toThrow('sem contraparte');
});

it('pairs scoped pocket movements, learns a confirmed destination and reverses without double counting', async () => {
  const imports = statementImports();
  const bank = await account('Pocket bank');
  const other = await account('Another pocket bank');
  const pocket = await run(() => accounts.createPocket(bank.id, 'Emergências'));
  const foreignPocket = await run(() => accounts.createPocket(other.id, 'Emergências'));
  const upload = (
    reference: string,
    date: string,
    description: string,
    amount: number,
    opening: number,
  ) =>
    run(() =>
      imports.upload(bank.id, Buffer.from(reference), 'pocket.csv', {
        institution: 'mercado_pago',
        reportType: 'account_statement',
        openingBalance: opening,
        closingBalance: opening + amount,
        items: [
          {
            sourceRow: 1,
            sourcePage: 1,
            transactionDate: date,
            description,
            sourceOperationId: reference,
            amount,
            balanceAfter: opening + amount,
          },
        ],
      }),
    );
  const draft = await upload(
    'pocket-deposit',
    '2026-11-10',
    'Reserva por gasto Reserva XPTO',
    -20000,
    100000,
  );
  expect(draft.items[0]).toMatchObject({ pocketMovement: true, transactionType: 'transfer' });
  await expect(
    run(() =>
      imports.review(
        draft.id,
        draft.items[0].id,
        {
          selected: true,
          transactionType: 'transfer',
          pocketId: foreignPocket.id,
        },
        String(draft.version),
      ),
    ),
  ).rejects.toThrow('cofrinho desta conta');
  const reviewed = await run(() =>
    imports.review(
      draft.id,
      draft.items[0].id,
      {
        selected: true,
        transactionType: 'transfer',
        pocketId: pocket.id,
      },
      String(draft.version),
    ),
  );
  await run(() => imports.confirm(reviewed.id, reviewed.version, 'pocket-deposit-key'));
  expect((await run(() => accounts.find(bank.id))).balance).toBe(80000);
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(20000);
  const second = await upload(
    'pocket-deposit-second',
    '2026-11-12',
    'Reserva por gasto Reserva XPTO',
    -5000,
    80000,
  );
  expect(second.items[0].pocketId).toBe(pocket.id);
  await run(() => imports.confirm(second.id, second.version, 'pocket-second-key'));
  await run(() => imports.confirm(second.id, second.version, 'pocket-second-key'));
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(25000);
  await run(() =>
    basis.correct(
      pocket.id,
      {
        expectedBalance: 25000,
        targetBalance: 30000,
        reason: 'Conferência no banco',
      },
      '2026-11-11',
    ),
  );
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(35000);
  const sameDay = await upload(
    'pocket-same-day',
    '2026-11-11',
    'Reserva por gasto Reserva XPTO',
    -2000,
    80000,
  );
  const movement = sameDay.items[0];
  expect(movement.pocketId).toBe(pocket.id);
  expect(movement.pocketReferenceKey).toBeTruthy();
  expect(movement.pocketReferenceCovered).toBeUndefined();
  await expect(
    run(() => imports.confirm(sameDay.id, sameDay.version, 'pocket-same-day-undecided')),
  ).rejects.toThrow('saldo de referência do cofrinho');
  await expect(
    run(() =>
      imports.review(
        sameDay.id,
        movement.id,
        {
          selected: true,
          transactionType: 'transfer',
          pocketId: pocket.id,
          pocketReferenceKey: randomUUID(),
          pocketReferenceCovered: true,
        },
        String(sameDay.version),
      ),
    ),
  ).rejects.toThrow('referência do cofrinho mudou');
  const decide = (version: number, covered: boolean) =>
    run(() =>
      imports.review(
        sameDay.id,
        movement.id,
        {
          selected: true,
          transactionType: 'transfer',
          pocketId: pocket.id,
          pocketReferenceKey: movement.pocketReferenceKey,
          pocketReferenceCovered: covered,
        },
        String(version),
      ),
    );
  const notCovered = await decide(sameDay.version, false);
  expect(notCovered.items[0].pocketReferenceCovered).toBe(false);
  const covered = await decide(notCovered.version, true);
  await run(() => imports.confirm(covered.id, covered.version, 'pocket-same-day-confirmed'));
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(35000);
  const sameDayConfirmed = await run(() => imports.preview(sameDay.id));
  await run(() => imports.reverse(sameDay.id, String(sameDayConfirmed.version)));
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(35000);
  const withdrawal = await upload(
    'pocket-withdrawal',
    '2026-11-13',
    'Dinheiro retirado Emergências',
    4000,
    75000,
  );
  expect(withdrawal.items[0].pocketId).toBe(pocket.id);
  await run(() => imports.confirm(withdrawal.id, withdrawal.version, 'pocket-withdrawal-key'));
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(31000);
  const confirmed = await run(() => imports.preview(withdrawal.id));
  await run(() => imports.reverse(confirmed.id, String(confirmed.version)));
  expect((await run(() => accounts.find(pocket.id))).balance).toBe(35000);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(75000);
});
it('confirms an imported invoice payment atomically and never duplicates its bank debit', async () => {
  const imports = statementImports();
  const bank = await account('Invoice import bank');
  const card = await run(() =>
    cards.create(
      { name: 'Invoice from statement', closingDay: 10, dueDay: 20, limit: 30000 },
      randomUUID(),
    ),
  );
  await purchase(card.id, 1, 6000, 1);
  const preview = await run(() =>
    imports.upload(bank.id, Buffer.from('invoice-bank-statement'), 'invoice.csv', {
      openingBalance: 100000,
      closingBalance: 97000,
      items: [
        {
          sourceRow: 1,
          sourcePage: 1,
          transactionDate: '2026-11-15',
          description: 'Pagamento fatura importado',
          sourceOperationId: 'invoice-payment-import',
          amount: -3000,
          balanceAfter: 97000,
        },
      ],
    }),
  );
  const item = preview.items[0];
  const reviewed = await run(() =>
    imports.review(
      preview.id,
      item.id,
      {
        selected: true,
        transactionType: 'expense',
        categoryId: null,
        cardId: card.id,
        cardBillMonth: '2026-11',
      },
      String(preview.version),
    ),
  );
  expect(reviewed.items[0]).toMatchObject({ cardId: card.id, cardBillMonth: '2026-11' });
  const balance = (await run(() => accounts.find(bank.id))).balance;
  expect((await currentCard(card.id)).bills.find((b) => b.month === '2026-11')?.paid).toBe(0);
  const key = randomUUID();
  const confirmed = await run(() => imports.confirm(preview.id, reviewed.version, key));
  expect(await run(() => imports.confirm(preview.id, reviewed.version, key))).toEqual(confirmed);
  const paid = (await currentCard(card.id)).bills.find((b) => b.month === '2026-11')!;
  expect(paid).toMatchObject({ paid: 3000, remaining: 3000 });
  expect((await run(() => accounts.find(bank.id))).balance).toBe(balance - 3000);
  const transactions = await run(() => ledger.exportRecords());
  const debit = transactions.find((t) => t.sourceOperationId === 'invoice-payment-import')!;
  expect(await run(() => ledger.find(debit.id))).toMatchObject({
    cardPayment: { cardId: card.id, billMonth: '2026-11' },
    transactionType: 'transfer',
  });
});

it('counts only payments made in the selected month and can explicitly include an older invoice', async () => {
  const planner = new PlanningService(
    new PlanningRepository(db.service),
    categories,
    ledger,
    accounts,
    cards,
  );
  const bank = await account('Across month payments');
  const card = await run(() =>
    cards.create(
      { name: 'Across month invoice', closingDay: 10, dueDay: 20, limit: 30000 },
      randomUUID(),
    ),
  );
  await purchase(card.id, 1, 10000, 1);
  let current = await currentCard(card.id);
  await run(() =>
    cards.payTransaction(
      card.id,
      '2026-11',
      { accountId: bank.id, date: '2026-11-15', amount: 4000, description: 'Primeira parte' },
      String(current.version),
      randomUUID(),
    ),
  );
  try {
    vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    current = await currentCard(card.id);
    await run(() =>
      cards.payTransaction(
        card.id,
        '2026-11',
        { accountId: bank.id, date: '2026-12-05', amount: 3000, description: 'Segunda parte' },
        String(current.version),
        randomUUID(),
      ),
    );
    const november = await run(() => planner.summary('2026-11'));
    expect(november.cardBills!.find((b) => b.cardId === card.id)).toMatchObject({
      paid: 4000,
      remaining: 6000,
      planned: 10000,
    });
    const december = await run(() => planner.summary('2026-12'));
    expect(
      december.cardBills!.find((b) => b.cardId === card.id && b.billMonth === '2026-11'),
    ).toMatchObject({ included: false, paid: 3000, remaining: 3000, planned: 6000 });
    const saved = await run(() =>
      planner.save('2026-12', {
        version: december.version,
        notes: '',
        contribution: null,
        lines: [],
        cardPlans: [{ accountId: card.accountId, billMonth: '2026-11', included: true }],
      }),
    );
    expect(
      saved.cardBills!.find((b) => b.cardId === card.id && b.billMonth === '2026-11'),
    ).toMatchObject({ included: true, paid: 3000 });
  } finally {
    vi.setSystemTime(new Date('2026-11-15T15:00:00Z'));
  }
});

import { SharingService } from '../../workspaces/services/sharing.service.js';
import { AlertsService } from '../../alerts/services/alerts.service.js';
import { RecognitionService } from '../../ledger/services/recognition.service.js';
const sharing = new SharingService(db.service);
const planningCycle = new PlanningService(
  new PlanningRepository(db.service),
  categories,
  ledger,
  accounts,
  cards,
);
const alerts = new AlertsService(db.service, cards, planningCycle, commitments);
const recognitionCrypto = new FinancialCryptoService(db.service, {
  appDataKey: Buffer.alloc(32, 7).toString('base64'),
} as never);
const recognition = new RecognitionService(
  db.service,
  accounts,
  categories,
  parties,
  cards,
  cards,
  receipts,
);
it('uses optional account defaults by direction while preserving explicit choices, recognized rules and archived categories', async () => {
  const expense = await run(() =>
    categories.save({ name: 'Default expense cycle', type: 'expense', color: '#f28a97' }),
  );
  const income = await run(() =>
    categories.save({ name: 'Default income cycle', type: 'income', color: '#5ee9b5' }),
  );
  const a = await run(() =>
    accounts.create({
      name: 'Defaults cycle',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 10000,
      openingDate: '2026-01-01',
      defaultIncomeCategoryId: income.id,
      defaultExpenseCategoryId: expense.id,
    }),
  );
  const base = {
    accountId: a.id,
    description: 'Defaults test',
    transactionDate: '2026-11-01',
    amount: -100,
    transactionType: 'expense' as const,
  };
  expect((await run(() => ledger.create(base))).categoryId).toBe(expense.id);
  expect(
    (await run(() => ledger.create({ ...base, amount: 100, transactionType: 'income' })))
      .categoryId,
  ).toBe(income.id);
  expect(
    (await run(() => ledger.create({ ...base, categoryId: null, categoryChoiceExplicit: true })))
      .categoryId,
  ).toBeNull();
  await expect(
    run(() =>
      accounts.create({
        name: 'Wrong defaults',
        institution: 'mercado_pago',
        type: 'checking',
        defaultExpenseCategoryId: income.id,
      }),
    ),
  ).rejects.toThrow('tipo correspondente');
  const manualNone = await run(() =>
    ledger.create({
      ...base,
      description: 'Explicit uncategorized cycle',
      categoryId: null,
      categoryChoiceExplicit: true,
    }),
  );
  expect(
    (await run(() => recognition.queue())).items.some((i) => i.transactionId === manualNone.id),
  ).toBe(false);
  await run(() => categories.archive(expense.id));
  expect((await run(() => ledger.create(base))).categoryId).toBeNull();
});
it('forecasts recurring card charges and replaces them with one confirmed or linked purchase, including cancellation and retry', async () => {
  const { card } = await makeCard('Recurring cycle');
  const rule = await run(() =>
    cards.saveRecurring(card.id, {
      name: 'Streaming cycle',
      amount: 1900,
      chargeDay: 5,
      startMonth: '2026-11',
    }),
  );
  expect(
    (await run(() => cards.planningBills('2026-11'))).find((b) => b.cardId === card.id)?.amount,
  ).toBe(1900);
  const first = await run(() =>
    cards.confirmRecurring(
      card.id,
      rule.id,
      '2026-11',
      String(card.version),
      'recurring-cycle-first',
    ),
  );
  const current = await currentCard(card.id);
  expect(current.purchases.filter((p) => !p.canceled)).toHaveLength(1);
  expect(
    (await run(() => cards.planningBills('2026-11'))).find((b) => b.cardId === card.id)?.amount,
  ).toBe(1900);
  expect(
    (
      await run(() =>
        cards.confirmRecurring(
          card.id,
          rule.id,
          '2026-11',
          String(current.version),
          'recurring-cycle-again',
        ),
      )
    ).id,
  ).toBe(first.id);
  await run(() =>
    cards.cancelPurchase(card.id, first.id, String(current.version), 'recurring-cycle-cancel'),
  );
  const updated = await currentCard(card.id);
  const recreated = await run(() =>
    cards.confirmRecurring(
      card.id,
      rule.id,
      '2026-11',
      String(updated.version),
      'recurring-cycle-replace',
    ),
  );
  expect(recreated.id).not.toBe(first.id);
  const beforeManual = await currentCard(card.id);
  const existing = await run(() =>
    cards.purchase(
      card.id,
      {
        description: 'Manual recurring cycle',
        amount: 2100,
        installments: 1,
        purchaseDate: '2026-11-06',
      },
      String(beforeManual.version),
      'recurring-cycle-manual',
    ),
  );
  const second = await run(() =>
    cards.saveRecurring(card.id, {
      name: 'Manual recurring cycle',
      amount: 2100,
      chargeDay: 6,
      startMonth: '2026-11',
    }),
  );
  const beforeLink = await currentCard(card.id);
  await run(() =>
    cards.confirmRecurring(
      card.id,
      second.id,
      '2026-11',
      String(beforeLink.version),
      'recurring-cycle-link',
      existing.id,
    ),
  );
  expect((await currentCard(card.id)).purchases.filter((p) => !p.canceled)).toHaveLength(2);
});
it('round-trips pockets, default categories and recurring card associations in backup v13', async () => {
  const complete = new DataExportService(
    accounts,
    categories,
    ledger,
    receipts,
    new RestoreRepository(db.service),
    planningCycle,
    parties,
    basis,
    commitments,
    cards,
    wealth,
  );
  const pocketBank = await account('Restorable cofrinho bank');
  const pocket = await run(() => accounts.createPocket(pocketBank.id, 'Restorable cofrinho'));
  await run(() => accounts.rememberPocketAlias(pocket.id, 'reserva por gasto casa'));
  const source = await run(() => complete.backup());
  expect(source.version).toBe(13);
  expect(source.cards!.recurringCharges!.length).toBeGreaterThan(0);
  const workspace = await db.forUser(
    db.user,
    async () => {
      const [w] = await db.service.query(
        "INSERT INTO wallet.workspaces(user_id,name,description,color) VALUES($1,'Cycle restored','','emerald') RETURNING id",
        [db.user],
      );
      return w.id;
    },
    false,
    null,
  );
  await db.forUser(
    db.user,
    async () => {
      const draft = await complete.preview(source);
      await complete.confirm(draft.id);
      const restored = await complete.backup();
      const restoredBank = restored.accounts.find((entry) => entry.name === pocketBank.name);
      expect(restored.accounts.find((entry) => entry.name === pocket.name)).toMatchObject({
        parentAccountId: restoredBank?.id,
        pocketAliases: ['reserva por gasto casa'],
      });
      expect(restoredBank?.id).not.toBe(pocketBank.id);
      expect(restored.cards!.recurringCharges).toHaveLength(source.cards!.recurringCharges!.length);
      expect(
        restored.accounts.find((a) => a.name === 'Defaults cycle')?.defaultIncomeCategoryId,
      ).toBe(restored.categories.find((c) => c.name === 'Default income cycle')?.id);
    },
    false,
    workspace,
  );
});
it('previews recognition batches, rejects persistently, preserves money and prevents stale overwrites with undo', async () => {
  const cat = await run(() =>
    categories.save({ name: 'Recognition category cycle', type: 'expense', color: '#f28a97' }),
  );
  const replacement = await run(() =>
    categories.save({ name: 'Recognition manual category', type: 'expense', color: '#f28a97' }),
  );
  const a = await account('Recognition cycle');
  const agent = await run(() => parties.create('Recognition manual counterparty'));
  const t = await run(() =>
    ledger.create({
      accountId: a.id,
      description: 'Recognition cycle transaction',
      amount: -150,
      transactionDate: '2026-11-02',
      transactionType: 'expense',
    }),
  );
  await run(() =>
    accounts.update(
      a.id,
      { name: a.name, institution: a.institution, type: a.type, defaultExpenseCategoryId: cat.id },
      String(a.version),
    ),
  );
  const candidate = (await run(() => recognition.queue())).items.find(
    (i) => i.transactionId === t.id,
  )!;
  expect(candidate.categoryId).toBe(cat.id);
  recognitionCrypto.onModuleInit();
  const draft = await run(() =>
    recognition.preview(
      [candidate.signature],
      [{ signature: candidate.signature, categoryId: replacement.id }],
      [{ signature: candidate.signature, counterpartyId: agent.id }],
    ),
  );
  expect(draft.items[0]).toMatchObject({ categoryId: replacement.id, counterpartyId: agent.id });
  const before = (await run(() => accounts.find(a.id))).balance;
  await run(async () => {
    const [row] = await db.service.query(
      'SELECT payload FROM wallet.recognition_previews WHERE id=$1',
      [draft.id],
    );
    const ciphertext = await recognitionCrypto.encrypt(
      db.service.workspaceId,
      'recognition-preview',
      draft.id,
      row.payload,
    );
    await db.service.query(
      'UPDATE wallet.recognition_previews SET payload=NULL,payload_ciphertext=$2 WHERE id=$1',
      [draft.id, ciphertext],
    );
  });
  await run(() => recognition.confirm(draft.id, 'recognition-cycle-confirm'));
  expect(await run(() => ledger.find(t.id))).toMatchObject({
    categoryId: replacement.id,
    counterpartyId: agent.id,
  });
  expect((await run(() => accounts.find(a.id))).balance).toBe(before);
  const change = (await run(() => recognition.changes())).find((c) => c.transactionId === t.id)!;
  await run(async () => {
    const [row] = await db.service.query(
      'SELECT before_data FROM wallet.recognition_changes WHERE id=$1',
      [change.id],
    );
    const ciphertext = await recognitionCrypto.encrypt(
      db.service.workspaceId,
      'recognition-change',
      change.id,
      row.before_data,
    );
    await db.service.query(
      'UPDATE wallet.recognition_changes SET before_data=NULL,before_data_ciphertext=$2 WHERE id=$1',
      [change.id, ciphertext],
    );
  });
  await run(() => recognition.undo(change.id, 'recognition-cycle-undo'));
  expect(await run(() => ledger.find(t.id))).toMatchObject({
    categoryId: null,
    counterpartyId: null,
  });
  const next = (await run(() => recognition.queue())).items.find((i) => i.transactionId === t.id)!;
  await run(() => recognition.reject([next.signature]));
  expect(
    (await run(() => recognition.queue())).items.some((i) => i.signature === next.signature),
  ).toBe(false);
  const latest = await run(() => accounts.find(a.id));
  await run(() =>
    accounts.update(
      a.id,
      { name: a.name, institution: a.institution, type: a.type, defaultExpenseCategoryId: null },
      String(latest.version),
    ),
  );
  const another = await run(() =>
    ledger.create({
      accountId: a.id,
      description: 'Stale recognition',
      amount: -100,
      transactionDate: '2026-11-03',
      transactionType: 'expense',
    }),
  );
  const newest = await run(() => accounts.find(a.id));
  await run(() =>
    accounts.update(
      a.id,
      { name: a.name, institution: a.institution, type: a.type, defaultExpenseCategoryId: cat.id },
      String(newest.version),
    ),
  );
  const stale = (await run(() => recognition.queue())).items.find(
    (i) => i.transactionId === another.id,
  )!;
  const preview = await run(() => recognition.preview([stale.signature]));
  await run(() =>
    ledger.update(
      another.id,
      {
        accountId: a.id,
        description: 'Now manual',
        amount: -100,
        transactionDate: '2026-11-03',
        transactionType: 'expense',
        categoryId: cat.id,
      },
      String(another.version),
    ),
  );
  await expect(
    run(() => recognition.confirm(preview.id, 'recognition-cycle-stale')),
  ).rejects.toThrow('mudou');
});
it('shares through expiring invitations, enforces reader/editor/owner capabilities, records actor and revokes access', async () => {
  const [{ id: workspace }] = await db.engine
    .query<{ id: string }>('SELECT id FROM wallet.workspaces WHERE user_id=$1 AND is_default', [
      db.user,
    ])
    .then((r) => r.rows);
  const invite = await run(() => sharing.invite({ email: 'reader@example.com', role: 'reader' }));
  await expect(
    db.forUser(db.other, () => sharing.accept(invite.token, 'wrong@example.com'), false, null),
  ).rejects.toThrow('outro e-mail');
  await db.forUser(db.other, () => sharing.accept(invite.token, 'reader@example.com'), false, null);
  expect(
    (await db.forUser(db.other, () => accounts.list(), true, workspace)).length,
  ).toBeGreaterThan(0);
  await expect(
    db.forUser(
      db.other,
      () =>
        accounts.create({ name: 'Reader denied', type: 'checking', institution: 'mercado_pago' }),
      false,
      workspace,
    ),
  ).rejects.toThrow('apenas consultar');
  await expect(
    db.forUser(db.other, async () => db.service.requireExport(), true, workspace),
  ).rejects.toThrow('apenas consultar');
  await db.forUser(
    db.other,
    async () => {
      await expect(
        db.service.query("UPDATE wallet.financial_accounts SET name='Forbidden' WHERE user_id=$1", [
          db.user,
        ]),
      ).rejects.toThrow();
    },
    true,
    workspace,
  );
  const readerAlerts = await db.forUser(db.other, () => alerts.sync(), false, workspace, true);
  expect(readerAlerts.preferences.bills).toBe(true);
  const ownerAlerts = await run(() => alerts.list());
  await db.forUser(
    db.other,
    () =>
      alerts.save({
        dueDays: 1,
        budgetPercent: 80,
        bills: false,
        budgets: false,
        negativeBalance: false,
      }),
    false,
    workspace,
    true,
  );
  expect((await run(() => alerts.list())).preferences).toEqual(ownerAlerts.preferences);
  expect(
    await db.forUser(
      db.other,
      () =>
        db.service.query(
          "UPDATE wallet.financial_accounts SET name='Reader cannot write' WHERE user_id=$1 RETURNING id",
          [db.user],
        ),
      false,
      workspace,
      true,
    ),
  ).toEqual([]);
  await expect(
    db.forUser(
      db.other,
      () =>
        accounts.create({
          name: 'Reader RLS blocked',
          type: 'checking',
          institution: 'mercado_pago',
        }),
      false,
      workspace,
      true,
    ),
  ).rejects.toThrow();
  await run(() => sharing.change(db.other, 'editor'));
  const edited = await db.forUser(
    db.other,
    () =>
      accounts.create({
        name: 'Shared editor cycle',
        type: 'checking',
        institution: 'mercado_pago',
      }),
    false,
    workspace,
  );
  await expect(
    db.forUser(db.other, async () => db.service.requireOwner(), false, workspace),
  ).rejects.toThrow('proprietário');
  const audit = await run(() =>
    db.service.query('SELECT actor_id FROM wallet.actor_audit WHERE record_id=$1', [edited.id]),
  );
  expect(audit[0].actor_id).toBe(db.other);
  await run(() => sharing.change(db.other));
  await expect(db.forUser(db.other, () => accounts.list(), true, workspace)).rejects.toThrow(
    'Espaço não encontrado',
  );
  const expired = await run(() => sharing.invite({ email: 'reader@example.com', role: 'reader' }));
  await db.engine.query(
    "UPDATE wallet.workspace_invites SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",
    [expired.id],
  );
  await expect(
    db.forUser(db.other, () => sharing.accept(expired.token, 'reader@example.com'), false, null),
  ).rejects.toThrow('Convite inválido');
  const revoked = await run(() => sharing.invite({ email: 'reader@example.com', role: 'reader' }));
  await run(() => sharing.revoke(revoked.id));
  await expect(
    db.forUser(db.other, () => sharing.accept(revoked.token, 'reader@example.com'), false, null),
  ).rejects.toThrow('Convite inválido');
});
it('persists alert preferences, read/dismiss state and condition deduplication separately for each participant', async () => {
  const first = await run(() => alerts.sync());
  expect(first.items.length).toBeGreaterThan(0);
  const item = first.items[0];
  await run(() => alerts.action(item.id, 'dismiss'));
  expect((await run(() => alerts.sync())).items.some((i) => i.id === item.id)).toBe(false);
  const p = {
    dueDays: 7,
    budgetPercent: 90,
    budgetEarly: false,
    bills: false,
    budgets: false,
    negativeBalance: false,
  };
  await run(() => alerts.save(p));
  expect((await run(() => alerts.list())).preferences).toEqual(p);
  expect((await run(() => alerts.list())).items).toHaveLength(0);
  await db.forUser(db.other, async () =>
    expect((await alerts.list()).preferences.bills).toBe(true),
  );
});

it('confirms an encrypted invoice once and projects only current and remaining installments', async () => {
  const { card } = await makeCard('Invoice import');
  const repository = new CardsRepository(db.service);
  const crypto = new FinancialCryptoService(db.service, {
    financialDataKek: Buffer.alloc(32, 42).toString('base64'),
  } as Configuration);
  const service = new CardInvoiceImportsService(
    repository,
    new CardInvoiceImportsRepository(db.service, crypto),
    crypto,
    cards,
  );
  const file = {
    originalname: 'fatura.csv',
    buffer: Buffer.from('Data;Descrição;Parcela;Valor\n10/10/2026;Loja Teste;2/3;30,00'),
  } as Express.Multer.File;
  const preview = await run(() => service.import(card.id, '2026-11', file));
  expect((await currentCard(card.id)).bills).toEqual([]);
  const confirmed = await run(() => service.confirm(preview.id, String(preview.version)));
  expect(confirmed.status).toBe('confirmed');
  expect(await run(() => service.confirm(preview.id, String(preview.version)))).toEqual(confirmed);
  expect((await currentCard(card.id)).bills.map((bill) => [bill.month, bill.total])).toEqual([
    ['2026-11', 3000],
    ['2026-12', 3000],
  ]);
});

it('replaces an omitted manual purchase and uses the disclosed invoice balance adjustment', async () => {
  const { card } = await makeCard('Invoice replacement');
  await run(() => cards.opening(card.id, '2026-11', 3000, String(card.version), randomUUID()));
  const omitted = await purchase(card.id, (await currentCard(card.id)).version, 2500, 1);
  const future = await run(async () =>
    cards.purchase(
      card.id,
      {
        description: 'Compra futura fora do PDF',
        purchaseDate: '2026-11-12',
        amount: 7500,
        installments: 2,
        firstBillMonth: '2026-12',
      },
      String((await currentCard(card.id)).version),
      randomUUID(),
    ),
  );
  await run(async () =>
    cards.setBillTotal(card.id, '2026-11', 9000, String((await currentCard(card.id)).version)),
  );
  await run(async () =>
    cards.setBillTotal(card.id, '2026-11', 8000, String((await currentCard(card.id)).version)),
  );
  const manuallyAdjusted = (await currentCard(card.id)).bills.find(
    (bill) => bill.month === '2026-11',
  );
  expect(manuallyAdjusted?.total).toBe(8000);
  expect(
    manuallyAdjusted?.entries.filter(
      (entry) => entry.active && entry.description === 'Ajuste manual da fatura',
    ),
  ).toHaveLength(1);
  await run(() =>
    cards.applyInvoice(
      card.id,
      '2026-11',
      3000,
      [
        {
          date: '2026-11-08',
          description: 'Compra do PDF',
          amount: 5000,
          installmentNumber: null,
          installmentCount: null,
        },
      ],
      randomUUID(),
      async () => [{ purchaseId: null, confidence: 'unmatched' }],
    ),
  );
  const result = await currentCard(card.id);
  const bill = result.bills.find((item) => item.month === '2026-11');
  expect(result.purchases.find((item) => item.id === omitted.id)?.canceled).toBe(true);
  expect(result.purchases.find((item) => item.id === future.id)?.canceled).toBe(true);
  expect(
    result.bills.filter((item) => item.month > '2026-11').every((item) => item.total === 0),
  ).toBe(true);
  expect(bill?.total).toBe(3000);
  expect(bill?.paid).toBe(0);
  expect(
    bill?.entries
      .filter((entry) => entry.active)
      .map((entry) => entry.kind)
      .sort(),
  ).toEqual(['invoice_adjustment', 'purchase']);
});

it('applies an invoice balance with earlier debt and preserves settled bank payments', async () => {
  const { card, bank } = await makeCard('Invoice with prior balance');
  await run(() => cards.opening(card.id, '2026-10', 4000, String(card.version), randomUUID()));
  await purchase(card.id, (await currentCard(card.id)).version, 5000, 1);
  for (const date of ['2026-11-05', '2026-11-15']) {
    const version = (await currentCard(card.id)).version;
    await run(() =>
      cards.pay(
        card.id,
        '2026-11',
        { mode: 'create', accountId: bank.id, date, amount: 1000 },
        String(version),
        randomUUID(),
      ),
    );
  }
  await run(() =>
    cards.applyInvoice(
      card.id,
      '2026-11',
      3000,
      [
        {
          date: '2026-11-04',
          description: 'Compra da fatura',
          amount: 5500,
          installmentNumber: null,
          installmentCount: null,
        },
      ],
      randomUUID(),
      async () => [{ purchaseId: null, confidence: 'unmatched' }],
      [{ date: '2026-11-05', description: 'PAGAMENTO ON LINE', amount: 1000, kind: 'payment' }],
    ),
  );
  const result = await currentCard(card.id);
  expect(result.bills.find((bill) => bill.month === '2026-10')?.remaining).toBe(0);
  expect(result.bills.find((bill) => bill.month === '2026-11')).toMatchObject({
    remaining: 2000,
    paid: 2000,
  });
  expect((await run(() => accounts.find(bank.id))).balance).toBe(98000);
  const corrected = {
    billMonth: '2026-11',
    total: 3000,
    lines: [
      {
        date: '2026-11-04',
        description: 'Compra da fatura',
        amount: 5500,
        installmentNumber: null,
        installmentCount: null,
      },
    ],
    sourceFormat: 'pdf' as const,
    warnings: [],
  };
  await run(() => cards.reconcileConfirmedInvoice(card.id, '2026-11', corrected));
  await run(() => cards.reconcileConfirmedInvoice(card.id, '2026-11', corrected));
  expect((await currentCard(card.id)).bills.find((bill) => bill.month === '2026-11')).toMatchObject(
    { total: 3000, remaining: 1000, paid: 2000 },
  );
  expect((await run(() => accounts.find(bank.id))).balance).toBe(98000);
});

it('confirms a C6 invoice with a later annual-fee date, unlinked credits and future installments exactly once', async () => {
  const { card, bank } = await makeCard('C6 import regression');
  const repository = new CardsRepository(db.service);
  const crypto = new FinancialCryptoService(db.service, {
    financialDataKek: Buffer.alloc(32, 42).toString('base64'),
  } as Configuration);
  const service = new CardInvoiceImportsService(
    repository,
    new CardInvoiceImportsRepository(db.service, crypto),
    crypto,
    cards,
  );
  const file = {
    originalname: 'c6.csv',
    buffer: Buffer.from(
      'Data de Compra;Nome no Cartão;Final do Cartão;Categoria;Descrição;Parcela;Valor (em US$);Cotação (em R$);Valor (em R$)\n05/10/2026;Exemplo;1234;-;Inclusao de Pagamento;Única;0;0;-100.00\n24/10/2026;Exemplo;1234;-;Anuidade Diferenciada;5/12;0;0;80.00\n24/10/2026;Exemplo;1234;-;Estorno Tarifa;Única;0;0;-80.00\n25/10/2026;Exemplo;1234;-;Pagamento com pontos atomos;Única;0;0;-10.00\n06/10/2026;Exemplo;1234;-;Loja Exemplo;Única;0;0;50.00',
    ),
  } as Express.Multer.File;
  const preview = await run(() => service.import(card.id, '2026-11', file));
  const confirmed = await run(() => service.confirm(preview.id, String(preview.version)));
  expect(confirmed.status).toBe('confirmed');
  const result = await currentCard(card.id);
  expect(result.bills.find((bill) => bill.month === '2026-11')).toMatchObject({
    total: 4000,
    remaining: 4000,
    paid: 0,
  });
  expect(result.bills.some((bill) => bill.month < '2026-11')).toBe(false);
  expect(result.bills.find((bill) => bill.month === '2026-12')?.total).toBe(8000);
  const snapshot = await run(() => repository.snapshot());
  expect(
    snapshot.purchases.find(
      (purchase) => purchase.cardId === card.id && purchase.description === 'Anuidade Diferenciada',
    ),
  ).toMatchObject({ purchaseDate: '2026-10-24', firstBillMonth: '2026-07', installments: 12 });
  const entries = snapshot.entries.filter((entry) => entry.cardId === card.id);
  expect(
    entries
      .filter((entry) => entry.kind === 'invoice_adjustment')
      .map((entry) => entry.amount)
      .sort((a, b) => a - b),
  ).toEqual([1000, 8000]);
  await run(() => service.confirm(preview.id, String(preview.version)));
  expect(
    (await run(() => repository.snapshot())).entries.filter((entry) => entry.cardId === card.id),
  ).toHaveLength(entries.length);
  expect((await run(() => accounts.find(bank.id))).balance).toBe(100000);
});

it('keeps manual purchase chronology strict and refuses an imported recorded cycle before its source date', async () => {
  const { card } = await makeCard('Invoice chronology guards');
  const input = {
    description: 'Compra exemplo',
    purchaseDate: '2026-10-24',
    amount: 12000,
    installments: 12,
    firstBillMonth: '2026-07',
  };
  await expect(
    run(() => cards.purchase(card.id, input, String(card.version), randomUUID())),
  ).rejects.toThrow('primeira fatura');
  await expect(
    run(() => cards.purchase(card.id, input, String(card.version), randomUUID(), 3)),
  ).rejects.toThrow('primeira fatura');
  await expect(
    run(() => cards.purchase(card.id, input, String(card.version), randomUUID(), 13)),
  ).rejects.toThrow('Parcela inicial');
});

it.skipIf(!process.env.PLANNEDWALLET_INVOICE_FIXTURE)(
  'confirms a configured private invoice fixture without uploading it remotely',
  async () => {
    const { readFile } = await import('node:fs/promises');
    const { readCardInvoice } =
      await import('../../../core/financial-files/card-invoice-reader.js');
    const buffer = await readFile(process.env.PLANNEDWALLET_INVOICE_FIXTURE!);
    const month = process.env.PLANNEDWALLET_INVOICE_MONTH ?? '2026-11';
    const parsed = await readCardInvoice(buffer, 'invoice.csv', month);
    const { card, bank } = await makeCard('Private invoice fixture');
    const repository = new CardsRepository(db.service);
    const crypto = new FinancialCryptoService(db.service, {
      financialDataKek: Buffer.alloc(32, 42).toString('base64'),
    } as Configuration);
    const service = new CardInvoiceImportsService(
      repository,
      new CardInvoiceImportsRepository(db.service, crypto),
      crypto,
      cards,
    );
    const preview = await run(() =>
      service.import(card.id, month, {
        originalname: 'invoice.csv',
        buffer,
      } as Express.Multer.File),
    );
    await run(() => service.confirm(preview.id, String(preview.version)));
    const result = await currentCard(card.id);
    expect(result.bills.find((bill) => bill.month === month)).toMatchObject({
      total: parsed.total,
      remaining: parsed.total,
      paid: 0,
    });
    expect(result.bills.some((bill) => bill.month < month)).toBe(false);
    const snapshot = await run(() => repository.snapshot());
    const before = snapshot.entries.filter((entry) => entry.cardId === card.id).length;
    await run(() => service.confirm(preview.id, String(preview.version)));
    expect(
      (await run(() => repository.snapshot())).entries.filter((entry) => entry.cardId === card.id),
    ).toHaveLength(before);
    expect((await run(() => accounts.find(bank.id))).balance).toBe(100000);
  },
);

it('moves an unconfirmed invoice review to the explicitly selected month and preserves confirmed routing', async () => {
  const { card } = await makeCard('Invoice month routing');
  const crypto = new FinancialCryptoService(db.service, {
    financialDataKek: Buffer.alloc(32, 42).toString('base64'),
  } as Configuration);
  const service = new CardInvoiceImportsService(
    new CardsRepository(db.service),
    new CardInvoiceImportsRepository(db.service, crypto),
    crypto,
    cards,
  );
  const file = {
    originalname: 'month.csv',
    buffer: Buffer.from('Data;Descrição;Valor\n01/09/2026;Compra exemplo;20,00'),
  } as Express.Multer.File;
  const first = await run(() => service.import(card.id, '2026-11', file));
  const moved = await run(() => service.import(card.id, '2026-10', file));
  expect(moved.id).toBe(first.id);
  expect(moved).toMatchObject({ billMonth: '2026-10', parsed: { billMonth: '2026-10' } });
  await expect(run(() => service.confirm(first.id, String(first.version)))).rejects.toThrow();
  await run(() => service.confirm(moved.id, String(moved.version)));
  expect((await currentCard(card.id)).bills.map((bill) => bill.month)).toEqual(['2026-10']);
  const existing = await run(() => service.import(card.id, '2026-11', file));
  expect(existing).toMatchObject({ id: moved.id, billMonth: '2026-10', status: 'confirmed' });
  expect((await currentCard(card.id)).bills.map((bill) => bill.month)).toEqual(['2026-10']);
});

it('requires explicit replacement of the confirmed source, preserves its audit and rejects stale replacement intents', async () => {
  const { card } = await makeCard('Invoice replacement source');
  const crypto = new FinancialCryptoService(db.service, {
    financialDataKek: Buffer.alloc(32, 42).toString('base64'),
  } as Configuration);
  const repository = new CardInvoiceImportsRepository(db.service, crypto);
  const service = new CardInvoiceImportsService(
    new CardsRepository(db.service),
    repository,
    crypto,
    cards,
  );
  const file = (description: string, value: string) =>
    ({
      originalname: 'invoice.csv',
      buffer: Buffer.from(`Data;Descrição;Valor\n01/10/2026;${description};${value}`),
    }) as Express.Multer.File;
  const original = await run(() =>
    service.import(card.id, '2026-11', file('Compra original', '20,00')),
  );
  const confirmed = await run(() => service.confirm(original.id, String(original.version)));
  const next = await run(() =>
    service.import(card.id, '2026-11', file('Compra corrigida', '30,00')),
  );
  expect(next.replacesInvoiceId).toBe(original.id);
  await expect(run(() => service.confirm(next.id, String(next.version)))).rejects.toThrow(
    'autorize a substituição',
  );
  await expect(
    run(() => service.confirm(next.id, String(next.version), randomUUID())),
  ).rejects.toThrow();
  expect((await currentCard(card.id)).bills[0].total).toBe(2000);
  const replacement = await run(() => service.confirm(next.id, String(next.version), original.id));
  expect(replacement.status).toBe('confirmed');
  expect((await run(() => repository.get(original.id)))?.status).toBe('superseded');
  expect((await currentCard(card.id)).bills[0].total).toBe(3000);
  await expect(run(() => service.confirm(original.id, String(confirmed.version)))).rejects.toThrow(
    'Este registro mudou',
  );
  const superseded = await run(() => repository.get(original.id));
  await expect(
    run(() => service.confirm(original.id, String(superseded!.version))),
  ).rejects.toThrow('não está mais disponível');
  await run(() => service.confirm(next.id, String(replacement.version)));
  expect((await currentCard(card.id)).bills[0].total).toBe(3000);
});

it('learns a card issuer from confirmed encrypted sources without exposing another owner destination', async () => {
  const { card } = await makeCard('Generic issuer destination');
  const crypto = new FinancialCryptoService(db.service, {
    financialDataKek: Buffer.alloc(32, 42).toString('base64'),
  } as Configuration);
  const service = new CardInvoiceImportsService(
    new CardsRepository(db.service),
    new CardInvoiceImportsRepository(db.service, crypto),
    crypto,
    cards,
  );
  expect(
    (await run(() => service.destinations('c6'))).some((destination) => destination.id === card.id),
  ).toBe(false);
  const file = {
    originalname: 'Fatura_2026-11-05.csv',
    buffer: Buffer.from(
      'Data de Compra;Nome no Cartão;Final do Cartão;Categoria;Descrição;Parcela;Valor (em US$);Cotação (em R$);Valor (em R$)\n01/10/2026;Exemplo;1234;-;Compra exemplo;Única;0;0;50.00',
    ),
  } as Express.Multer.File;
  const preview = await run(() => service.import(card.id, '2026-11', file));
  await run(() => service.confirm(preview.id, String(preview.version)));
  expect(await run(() => service.destinations('c6'))).toContainEqual({
    id: card.id,
    name: 'Generic issuer destination',
  });
  expect(
    (await db.forUser(db.other, () => service.destinations('c6'))).some(
      (destination) => destination.id === card.id,
    ),
  ).toBe(false);
  expect(await run(() => service.destinations('__proto__'))).toEqual([]);
});

it('deletes card history while keeping the bank payment and a valid backup', async () => {
  const { card, bank } = await makeCard('Card to delete');
  await purchase(card.id, card.version, 12000, 1);
  const version = (await currentCard(card.id)).version;
  await run(() =>
    cards.pay(
      card.id,
      '2026-11',
      {
        mode: 'create',
        accountId: bank.id,
        date: '2026-11-15',
        amount: 3000,
      },
      String(version),
      randomUUID(),
    ),
  );
  const deleteVersion = (await currentCard(card.id)).version;
  const key = randomUUID();
  await run(() => cards.remove(card.id, String(deleteVersion), key));
  expect(await run(() => cards.remove(card.id, String(deleteVersion), key))).toEqual({
    id: card.id,
  });
  expect(await currentCard(card.id)).toBeUndefined();
  expect((await run(() => accounts.find(bank.id))).balance).toBe(97000);
  const exported = await run(() => backup.backup());
  expect(exported.accounts.some((account) => account.id === card.accountId)).toBe(false);
  expect(exported.transactions.some((entry) => entry.accountId === card.accountId)).toBe(false);
  expect(exported.transactions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ accountId: bank.id, amount: -3000, managedKind: null }),
    ]),
  );
});

it('requires explicit confirmation to replace a workspace import default and clears it on archive', async () => {
  const first = await run(() =>
    categories.save({ name: 'Gastos do mês', type: 'expense', color: '#f28a97' }),
  );
  const second = await run(() =>
    categories.save({ name: 'Gastos gerais', type: 'expense', color: '#d4af37' }),
  );
  await run(() => categories.setWorkspaceImportDefault(first.id, null));
  await expect(run(() => categories.setWorkspaceImportDefault(second.id, null))).rejects.toThrow(
    'O padrão do espaço mudou',
  );
  await run(() => categories.setWorkspaceImportDefault(second.id, first.id));
  expect(
    (await run(() => categories.list())).filter((c) => c.workspaceImportDefault).map((c) => c.id),
  ).toEqual([second.id]);
  const bank = await run(() =>
    accounts.create({
      name: 'Padrão de importação do espaço',
      institution: 'mercado_pago',
      type: 'checking',
      defaultExpenseCategoryId: first.id,
    }),
  );
  const imports = statementImports();
  const preview = await run(() =>
    imports.upload(bank.id, Buffer.from('workspace-import-default'), 'despesas.csv', {
      openingBalance: 10000,
      closingBalance: 9600,
      items: [
        {
          sourceRow: 1,
          sourcePage: 1,
          transactionDate: '2026-11-15',
          description: 'Compra comum',
          sourceOperationId: 'workspace-import-default-expense',
          amount: -400,
          balanceAfter: 9600,
        },
      ],
    }),
  );
  expect(preview.items[0]).toMatchObject({
    categoryId: second.id,
    categoryExplanation: 'Categoria padrão de gastos',
  });
  const edited = await run(() =>
    imports.review(
      preview.id,
      preview.items[0].id,
      { selected: true, transactionType: 'expense', categoryId: first.id },
      String(preview.version),
    ),
  );
  expect(edited.items[0].categoryId).toBe(first.id);
  await run(() => categories.archive(second.id));
  expect((await run(() => categories.list(true))).some((c) => c.workspaceImportDefault)).toBe(
    false,
  );
});

it('has independent early and limit budget alerts and keeps dismissed thresholds quiet', async () => {
  let actual = 850;
  const service = new AlertsService(
    db.service,
    cards,
    {
      summary: async () => ({
        lines: [
          { categoryId: null, name: 'Teste de orçamento', type: 'expense', planned: 1000, actual },
        ],
      }),
    },
    commitments,
  );
  const prefs = {
    dueDays: 3,
    budgetPercent: 85,
    budgetEarly: false,
    budgets: true,
    bills: false,
    negativeBalance: false,
  };
  expect((await run(() => service.save(prefs))).items).toHaveLength(0);
  const early = (await run(() => service.save({ ...prefs, budgetEarly: true }))).items[0];
  expect(early.title).toContain('faltam até 15%');
  await run(() => service.action(early.id, 'dismiss'));
  actual = 1000;
  const limit = (await run(() => service.sync())).items[0];
  expect(limit.title).toContain('limite do orçamento atingido');
  expect(limit.id).not.toBe(early.id);
  actual = 900;
  expect((await run(() => service.sync())).items).toHaveLength(0);
  actual = 1100;
  expect((await run(() => service.sync())).items[0].id).toBe(limit.id);
});

it('converts wealth history and investment snapshots without changing their contents', async () => {
  const investment = await makeHolding('Encrypted investment history');
  await run(() =>
    wealth.operate(
      investment.id,
      { kind: 'valuation', date: '2026-11-15', marketValue: 120000 },
      String(investment.version),
      randomUUID(),
    ),
  );
  await run(() => wealth.capture(randomUUID()));
  await run(async () => {
    const crypto = new FinancialCryptoService(db.service, {
      appDataKey: Buffer.alloc(32, 7).toString('base64'),
    } as never);
    crypto.onModuleInit();
    const repo = new WealthRepository(db.service);
    const before = await repo.snapshot();
    expect(before.events.some((row) => row.holdingId === investment.id)).toBe(true);
    expect(before.history.length).toBeGreaterThan(0);
    while (await crypto.migrateFinancialCopies(true)) {
      // Convert all pages in the test workspace.
    }
    const [history] = await db.service.query(
      'SELECT data,data_ciphertext FROM wallet.wealth_history WHERE id=$1',
      [before.history[0].id],
    );
    expect(history.data).toBeNull();
    expect(history.data_ciphertext.v).toBe(2);
    expect(await repo.snapshot()).toEqual(before);
    while (await crypto.migrateNumericAmounts(true)) {
      // Convert all pages of recorded amounts.
    }
    expect(await repo.snapshot()).toEqual(before);
    const holding = before.holdings.find((row) => row.id === investment.id)!;
    await repo.updateHolding({ ...holding, marketValue: 135000 });
    const [stored] = await db.service.query(
      'SELECT capital_minor,market_minor,amounts_ciphertext FROM wallet.investment_holdings WHERE id=$1',
      [holding.id],
    );
    expect(stored.capital_minor).toBeNull();
    expect(stored.market_minor).toBeNull();
    expect(stored.amounts_ciphertext.v).toBe(2);
    const afterEdit = await repo.snapshot();
    expect(afterEdit.holdings.find((row) => row.id === holding.id)?.marketValue).toBe(135000);
    while (await crypto.migrateNumericAmounts(false)) {
      // Restore all pages of recorded amounts.
    }
    while (await crypto.migrateFinancialCopies(false)) {
      // Restore the original storage format.
    }
    expect(await repo.snapshot()).toEqual(afterEdit);
  });
});

it('protects card limits, purchase amounts and installment descriptions during normal writes', async () => {
  recognitionCrypto.onModuleInit();
  const bank = await account('Protected card bank');
  const {
    rows: [workspace],
  } = await db.engine.query<{ id: string }>(
    'SELECT id FROM wallet.workspaces WHERE user_id=$1 AND is_default',
    [db.user],
  );
  await db.engine.query('UPDATE wallet.workspaces SET encrypt_financial_writes=true WHERE id=$1', [
    workspace.id,
  ]);
  try {
    const card = await run(() =>
      cards.create(
        {
          name: 'Protected card',
          paymentAccountId: bank.id,
          closingDay: 10,
          dueDay: 20,
          limit: 200000,
        },
        randomUUID(),
      ),
    );
    await purchase(card.id, card.version);
    expect(await currentCard(card.id)).toMatchObject({ debt: 10000, availableLimit: 190000 });
    await run(async () => {
      const [storedCard] = await db.service.query(
        'SELECT limit_minor,amounts_ciphertext FROM wallet.credit_cards WHERE id=$1',
        [card.id],
      );
      expect(storedCard).toMatchObject({ limit_minor: null, amounts_ciphertext: { v: 2 } });
      for (const [table, count] of [
        ['card_purchases', 1],
        ['card_bill_entries', 3],
      ] as const) {
        const rows = await db.service.query(
          `SELECT amount_minor,description,amounts_ciphertext,description_ciphertext FROM wallet.${table} WHERE card_id=$1`,
          [card.id],
        );
        expect(rows).toHaveLength(count);
        for (const row of rows)
          expect(row).toMatchObject({
            amount_minor: null,
            description: null,
            amounts_ciphertext: { v: 2 },
            description_ciphertext: { v: 2 },
          });
      }
    });
  } finally {
    await db.engine.query(
      'UPDATE wallet.workspaces SET encrypt_financial_writes=false WHERE id=$1',
      [workspace.id],
    );
  }
});

it('removes a deleted card from encrypted plans while preserving the other card', async () => {
  recognitionCrypto.onModuleInit();
  const { card: removed } = await makeCard('Delete from encrypted plan');
  const { card: retained } = await makeCard('Keep in encrypted plan');
  const {
    rows: [workspace],
  } = await db.engine.query<{ id: string }>(
    'SELECT id FROM wallet.workspaces WHERE user_id=$1 AND is_default',
    [db.user],
  );
  const repo = new PlanningRepository(db.service);
  const keep = {
    accountId: retained.accountId,
    billMonth: '2027-04',
    included: true,
    planned: 2000,
  };
  await db.engine.query('UPDATE wallet.workspaces SET encrypt_financial_writes=true WHERE id=$1', [
    workspace.id,
  ]);
  try {
    await run(() =>
      repo.save({
        month: '2027-04',
        notes: '',
        contribution: null,
        lines: [],
        cardPlans: [{ ...keep, accountId: removed.accountId, planned: 3000 }, keep],
      }),
    );
    await run(() => cards.remove(removed.id, String(removed.version), randomUUID()));
    await run(async () => {
      expect((await repo.find('2027-04'))?.cardPlans).toEqual([keep]);
      const [row] = await db.service.query(
        "SELECT card_plans,card_plans_ciphertext FROM wallet.monthly_plans WHERE month='2027-04-01'",
      );
      expect(row).toMatchObject({ card_plans: null, card_plans_ciphertext: { v: 2 } });
    });
  } finally {
    await db.engine.query(
      'UPDATE wallet.workspaces SET encrypt_financial_writes=false WHERE id=$1',
      [workspace.id],
    );
  }
});
