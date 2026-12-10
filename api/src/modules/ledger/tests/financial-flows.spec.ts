import { readDailyTotals } from '../../../core/database/account-daily-totals.js';
import { BalanceBasisService } from '../../accounts/services/balance-basis.service.js';
import { BalanceBasisRepository } from '../../accounts/repositories/balance-basis.repository.js';
import { CounterpartiesService } from '../../counterparties/services/counterparties.service.js';
import { CounterpartiesRepository } from '../../counterparties/repositories/counterparties.repository.js';
import { ImportReconciliationService } from '../../imports/services/import-reconciliation.service.js';
import { ImportReconciliationRepository } from '../../imports/repositories/import-reconciliation.repository.js';
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { TestDatabase } from '../../../../test/database-harness.js';
import { AccountsRepository } from '../../accounts/repositories/accounts.repository.js';
import { AccountsService } from '../../accounts/services/accounts.service.js';
import { CategoriesRepository } from '../../categories/repositories/categories.repository.js';
import { CategoriesService } from '../../categories/services/categories.service.js';
import { LedgerRepository } from '../repositories/ledger.repository.js';
import { LedgerService } from '../services/ledger.service.js';
import { IdempotencyService } from '../services/idempotency.service.js';
import { DataExportService } from '../../data-export/services/data-export.service.js';
import { RestoreRepository } from '../../data-export/repositories/restore.repository.js';
import { ImportsService } from '../../imports/services/imports.service.js';
import { ImportsRepository } from '../../imports/repositories/imports.repository.js';
import { FinancialCryptoService } from '../../../core/crypto/financial-crypto.js';
import type { TransactionActionEvent } from '../../../core/database/transaction-action.js';
const db = new TestDatabase();
const totalsCrypto = new FinancialCryptoService(db.service, {
  appDataKey: Buffer.alloc(32, 7).toString('base64'),
} as never);

const balanceBasis = new BalanceBasisService(new BalanceBasisRepository(db.service));
const accounts = new AccountsService(new AccountsRepository(db.service));
const categories = new CategoriesService(new CategoriesRepository(db.service));
const counterparties = new CounterpartiesService(
  new CounterpartiesRepository(db.service),
  accounts,
  categories,
);
const ledger = new LedgerService(
  new LedgerRepository(db.service),
  accounts,
  categories,
  new IdempotencyService(db.service),
  counterparties,
  balanceBasis,
);
import { PlanningRepository } from '../../planning/repositories/planning.repository.js';
import { PlanningService } from '../../planning/services/planning.service.js';
const backups = new DataExportService(
  accounts,
  categories,
  ledger,
  new IdempotencyService(db.service),
  new RestoreRepository(db.service),
  new PlanningService(new PlanningRepository(db.service), categories, ledger, accounts),
  counterparties,
  balanceBasis,
);
const imports = new ImportsService(
  new ImportsRepository(db.service),
  accounts,
  ledger,
  new IdempotencyService(db.service),
  categories,
  ledger,
  new ImportReconciliationService(new ImportReconciliationRepository(db.service)),
  counterparties,
  balanceBasis,
);
let first: string;
let second: string;
beforeAll(async () => {
  await db.initialize();
  totalsCrypto.onModuleInit();
  await db.forUser(db.user, async () => {
    first = (
      await accounts.create({
        name: 'Main',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 10000,
        openingDate: '2026-01-01',
      })
    ).id;
    second = (
      await accounts.create({
        name: 'Reserve',
        institution: 'other',
        type: 'reserve',
        openingBalance: 0,
        openingDate: '2026-01-01',
      })
    ).id;
  });
});
afterAll(() => db.close());
describe('Financial integrity with PostgreSQL RLS', () => {
  it('records exact movements and transfers without counting them as income', async () => {
    await db.forUser(db.user, async () => {
      await ledger.create({
        accountId: first,
        transactionDate: '2026-01-02',
        description: 'Salary',
        amount: 50000,
        transactionType: 'income',
      });
      const input = {
        fromAccountId: first,
        toAccountId: second,
        transactionDate: '2026-01-03',
        description: 'Reserve',
        amount: 15000,
      };
      const events: TransactionActionEvent[] = [];
      const stop = db.service.onTransactionAction('transfer_recorded', (event) => {
        events.push(event);
      });
      const transfer = await ledger.transfer(input, 'transfer-one');
      expect(await ledger.transfer(input, 'transfer-one')).toEqual(transfer);
      stop();
      expect(events).toHaveLength(1);
      expect(events[0].changes).toHaveLength(2);
      expect(events[0].changes.map((change) => change.after?.amountMinor).sort()).toEqual([
        '-15000',
        '15000',
      ]);
      expect((await accounts.find(first)).balance).toBe(45000);
      expect((await accounts.find(second)).balance).toBe(15000);
      expect(await ledger.summary('2026-01-01', '2026-02-01')).toEqual({
        income: 50000,
        expense: 0,
        unclassified: 0,
        expenseGroups: [],
        expenseCategories: [],
      });
      await expect(ledger.transfer({ ...input, amount: 1 }, 'transfer-one')).rejects.toThrow(
        'outra operação',
      );
    });
  });
  it('rolls back partial writes when the destination account is archived', async () => {
    const future = await db.forUser(db.user, () =>
      accounts.create({
        name: 'Future',
        institution: 'other',
        type: 'checking',
        openingBalance: 0,
        openingDate: '2026-12-01',
      }),
    );
    await db.engine.query('UPDATE wallet.financial_accounts SET archived_at=now() WHERE id=$1', [
      future.id,
    ]);
    const count = await db.forUser(db.user, async () => (await ledger.exportRecords()).length);
    await expect(
      db.forUser(db.user, () =>
        ledger.transfer(
          {
            fromAccountId: first,
            toAccountId: future.id,
            amount: 2000,
            description: 'Archived destination',
            transactionDate: '2026-02-01',
          },
          'bad-transfer',
        ),
      ),
    ).rejects.toThrow();
    expect(await db.forUser(db.user, async () => (await ledger.exportRecords()).length)).toBe(
      count,
    );
  });
  it('denies cross-user reads and references and does not leak pool scope', async () => {
    await db.forUser(db.other, async () => {
      expect(await accounts.list()).toEqual([]);
      await expect(accounts.find(first)).rejects.toThrow('não encontrada');
    });
    await expect(
      db.forUser(db.other, () =>
        db.service.query(
          'INSERT INTO wallet.transactions(id,user_id,account_id,transaction_date,description,amount_minor,transaction_type) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [randomUUID(), db.other, first, '2026-01-01', 'Bad reference', -100, 'expense'],
        ),
      ),
    ).rejects.toThrow();
    await db.engine.exec('SET ROLE plannedwallet_runtime');
    try {
      expect((await db.engine.query('SELECT * FROM wallet.financial_accounts')).rows).toEqual([]);
    } finally {
      await db.engine.exec('RESET ROLE');
    }
    expect((await db.forUser(db.user, () => accounts.list())).length).toBe(3);
  });
  it('rejects stale edits and preserves opening positions with recorded history', async () => {
    await db.forUser(db.user, async () => {
      const item = await ledger.create({
        accountId: first,
        transactionDate: '2026-02-01',
        description: 'Groceries',
        amount: -1234,
        transactionType: 'expense',
      });
      const input = {
        accountId: first,
        transactionDate: item.transactionDate,
        description: 'Updated groceries',
        amount: -1235,
        transactionType: 'expense' as const,
      };
      expect((await ledger.update(item.id, input, '1'))?.version).toBe(2);
      await expect(ledger.update(item.id, input, '1')).rejects.toThrow('mudou');
      const a = await accounts.find(first);
      await expect(
        accounts.update(first, { ...a, openingBalance: 0 }, String(a.version)),
      ).rejects.toThrow('reconciliação');
    });
  });
  it('keeps distinct repeated source IDs and confirms imports idempotently', async () => {
    const repository = new ImportsRepository(db.service);
    await db.forUser(db.user, async () => {
      const openingBalance = (await accounts.find(first)).balance;
      const statement = { openingBalance, closingBalance: openingBalance + 30, items: [] };
      const id = await repository.create(first, 'test-file', 'synthetic.pdf', 'test', statement);
      for (const [i, amount] of [10, 20].entries())
        await repository.addItem(
          id,
          {
            sourceRow: i + 1,
            sourcePage: 1,
            transactionDate: '2026-03-01',
            description: 'Shared reference',
            sourceOperationId: 'same-reference',
            amount,
            balanceAfter: amount,
            transactionType: 'income',
          },
          false,
        );
      const review = await imports.preview(id);
      expect(review.items.length).toBe(2);
      const events: TransactionActionEvent[] = [];
      const stop = db.service.onTransactionAction('statement_import_confirmed', (event) => {
        events.push(event);
      });
      const confirmed = await imports.confirm(id, review.version, 'import-one');
      expect(await imports.confirm(id, review.version, 'import-one')).toEqual(confirmed);
      stop();
      expect(events).toHaveLength(1);
      expect(events[0].changes).toHaveLength(2);
      expect(
        (await ledger.exportRecords()).filter((t) => t.sourceOperationId === 'same-reference'),
      ).toHaveLength(2);
      const latest = await imports.preview(id);
      await imports.reverse(id, String(latest.version));
      expect(
        (await ledger.exportRecords()).filter((t) => t.sourceOperationId === 'same-reference'),
      ).toHaveLength(0);
    });
  });
  it('round-trips a backup into a second isolated owner without trusting source owner IDs', async () => {
    const backup = await db.forUser(db.user, () => backups.backup());
    expect(backup.format).toBe('plannedwallet');
    await db.forUser(db.other, async () => {
      const preview = await backups.preview({ ...backup, format: 'mywallet', user_id: db.user });
      await backups.confirm(preview.id);
      const restored = await backups.backup();
      expect(restored.format).toBe('plannedwallet');
      expect(restored.accounts.map((a) => a.openingBalance).sort()).toEqual(
        backup.accounts.map((a) => a.openingBalance).sort(),
      );
      expect(restored.transactions.map((t) => t.amount).sort()).toEqual(
        backup.transactions.map((t) => t.amount).sort(),
      );
      const repeated = await backups.preview({ ...backup, user_id: db.user });
      await backups.confirm(repeated.id);
      expect((await backups.backup()).transactions).toHaveLength(backup.transactions.length);
      expect(restored.accounts.some((a) => a.id === first)).toBe(false);
    });
  });
  it('enforces read-only snapshot transactions for backups', async () => {
    const backup = await db.forUser(db.user, () => backups.backup(), true);
    expect(backup.accounts.length).toBe(3);
    await expect(
      db.forUser(
        db.user,
        () =>
          accounts.create({
            name: 'Blocked',
            institution: 'other',
            type: 'cash',
            openingBalance: 0,
            openingDate: '2026-01-01',
          }),
        true,
      ),
    ).rejects.toThrow();
  });
  it('rolls back when a nested transaction fails even if its caller catches the error', async () => {
    const count = await db.forUser(db.user, async () => (await accounts.list()).length);
    await expect(
      db.forUser(db.user, async () => {
        await accounts.create({
          name: 'Rolled back',
          institution: 'other',
          type: 'cash',
          openingBalance: 0,
          openingDate: '2026-01-01',
        });
        try {
          await db.service.forUser(db.user, async () => {
            throw new Error('Nested financial failure');
          });
        } catch {}
      }),
    ).rejects.toThrow('Nested financial failure');
    expect(await db.forUser(db.user, async () => (await accounts.list()).length)).toBe(count);
  });
  it('adopts the opening amount supplied by a fully confirmed first statement', async () => {
    await db.forUser(db.user, async () => {
      const a = await accounts.create({
        name: 'Opening check',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 0,
        openingDate: '2026-01-01',
      });
      const repository = new ImportsRepository(db.service);
      const id = await repository.create(
        a.id,
        'opening-test',
        'synthetic.pdf',
        'mercado-pago/account-pdf/2',
        {
          openingBalance: 500,
          closingBalance: 510,
          items: [],
        },
      );
      await repository.addItem(
        id,
        {
          sourceRow: 1,
          sourcePage: 1,
          transactionDate: '2026-01-02',
          description: 'Income',
          sourceOperationId: 'opening-id',
          amount: 10,
          balanceAfter: 510,
          transactionType: 'income',
        },
        false,
      );
      expect((await imports.preview(id)).openingMismatch).toBe(true);
      expect((await imports.preview(id)).willInitializeOpening).toBe(true);
      await imports.confirm(id, 1, 'opening-mismatch');
      expect((await accounts.find(a.id)).openingBalance).toBe(500);
    });
  });
});

it('corrects the base idempotently without writing financial transactions or income/expense totals', async () => {
  await db.forUser(db.user, async () => {
    const account = await accounts.create({
      name: 'Balance correction test',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 10000,
      openingDate: '2026-01-01',
    });
    const before = await ledger.summary('2026-01-01', '2027-01-01');
    const adjustment = await ledger.adjustBalance(
      account.id,
      { expectedBalance: 10000, targetBalance: 7500, reason: 'Historical gap verified manually' },
      'manual-balance-proof',
    );
    expect(adjustment).toMatchObject({
      operation: 'manual',
      previousBase: 10000,
      newBase: 7500,
      details: { previousBalance: 10000, targetBalance: 7500, difference: -2500 },
    });
    expect(
      (await ledger.exportRecords()).filter((row) => row.accountId === account.id),
    ).toHaveLength(0);
    expect(
      await ledger.adjustBalance(
        account.id,
        { expectedBalance: 10000, targetBalance: 7500, reason: 'Historical gap verified manually' },
        'manual-balance-proof',
      ),
    ).toEqual(adjustment);
    expect(await accounts.find(account.id)).toMatchObject({ openingBalance: 7500, balance: 7500 });
    expect(await ledger.summary('2026-01-01', '2027-01-01')).toEqual(before);
  });
});
it('rejects stale/zero balance adjustments and reverses corrections without deleting original movements', async () => {
  const account = await db.forUser(db.user, () =>
    accounts.create({
      name: 'Correction reversal',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 1000,
      openingDate: '2026-01-01',
    }),
  );
  await expect(
    db.forUser(db.user, () =>
      ledger.adjustBalance(
        account.id,
        { expectedBalance: 900, targetBalance: 2000, reason: 'Stale balance' },
        'stale-balance',
      ),
    ),
  ).rejects.toThrow('saldo mudou');
  await expect(
    db.forUser(db.user, () =>
      ledger.adjustBalance(
        account.id,
        { expectedBalance: 1000, targetBalance: 1000, reason: 'No difference' },
        'zero-balance',
      ),
    ),
  ).rejects.toThrow('já corresponde');
  await expect(
    db.forUser(db.other, () =>
      ledger.adjustBalance(
        account.id,
        { expectedBalance: 1000, targetBalance: 2000, reason: 'Foreign' },
        'foreign-balance',
      ),
    ),
  ).rejects.toThrow('não encontrada');
  const adjustment = await db.forUser(db.user, () =>
    ledger.adjustBalance(
      account.id,
      { expectedBalance: 1000, targetBalance: 2000, reason: 'Verified statement snapshot' },
      'upward-balance',
    ),
  );
  await db.forUser(db.user, async () =>
    balanceBasis.undo(account.id, adjustment.id, (await accounts.find(account.id)).version),
  );
  expect((await db.forUser(db.user, () => accounts.find(account.id))).balance).toBe(1000);
});
it('round-trips base history separately from financial transactions', async () => {
  const backup = await db.forUser(db.user, () => backups.backup());
  const adjustment = backup.balanceHistory!.find(
    (row) => row.reason === 'Historical gap verified manually',
  )!;
  expect(adjustment.operation).toBe('manual');
  expect(backup.transactions.some((t) => t.balanceAdjustment)).toBe(false);
  const bad = structuredClone(backup);
  bad.accounts.find((a) => a.id === adjustment.accountId)!.openingBalance++;
  await expect(db.forUser(db.user, () => backups.preview(bad))).rejects.toThrow('backup');
  const space = await db.engine.query<{ id: string }>(
    "INSERT INTO wallet.workspaces(user_id,name) VALUES($1,'Base restore') RETURNING id",
    [db.user],
  );
  await db.forUser(
    db.user,
    async () => {
      const draft = await backups.preview(backup);
      await backups.confirm(draft.id);
      expect(
        (await balanceBasis.exportHistory()).some((event) => event.reason === adjustment.reason),
      ).toBe(true);
      expect(
        (await accounts.list()).find((a) => a.name === 'Balance correction test')?.balance,
      ).toBe(7500);
    },
    false,
    space.rows[0].id,
  );
});

it('creates and renames accounts without starting fields while preserving legacy values on edits', async () => {
  const { validateInput } = await import('../../../core/http/index.js');
  const { CreateAccountDto } = await import('../../accounts/dto/create-account.dto.js');
  const input = await validateInput(CreateAccountDto, {
    name: 'No starting setup',
    institution: 'mercado_pago',
    type: 'checking',
  });
  await db.forUser(db.user, async () => {
    const a = await accounts.create(input);
    expect(a.balance).toBe(0);
    const updated = await accounts.update(
      a.id,
      { ...input, name: 'Renamed without defaults' },
      String(a.version),
    );
    expect(updated.openingDate).toBe(a.openingDate);
    expect(updated.balance).toBe(0);
    const legacy = await accounts.create({
      ...input,
      name: 'Existing legacy account',
      openingBalance: 5500,
      openingDate: '2020-01-01',
    });
    const preserved = await accounts.update(legacy.id, input, String(legacy.version));
    expect(preserved).toMatchObject({
      openingBalance: 5500,
      openingDate: '2020-01-01',
      balance: 5500,
    });
  });
});

it('keeps each daily total equal to the active movements after financial workflows', async () => {
  await db.forUser(db.user, async () => {
    const input = {
      accountId: first,
      transactionDate: '2026-11-02',
      description: 'Rollup integrity check',
      amount: -2100,
      transactionType: 'expense' as const,
    };
    const item = await ledger.create(input);
    await ledger.update(item.id, { ...input, amount: -3200, transactionDate: '2026-11-03' }, '1');
    const reversed = await ledger.create({ ...input, description: 'Reversed private movement' });
    const crypto = new FinancialCryptoService(db.service, {
      appDataKey: Buffer.alloc(32, 7).toString('base64'),
    } as never);
    const repo = new LedgerRepository(db.service, crypto);
    await db.service.query(
      'UPDATE wallet.transactions SET merchant=$2,counterparty=$3 WHERE id=$1',
      [reversed.id, 'Private shop', 'Private counterparty'],
    );
    while (await repo.migrateTransactionLabels(true)) {
      // Convert all active label batches.
    }
    const [active] = await db.service.query(
      'SELECT merchant,counterparty,labels_ciphertext FROM wallet.transactions WHERE id=$1',
      [reversed.id],
    );
    expect(active.merchant).toBeNull();
    expect(active.counterparty).toBeNull();
    expect(active.labels_ciphertext.v).toBe(2);
    expect(await repo.find(reversed.id)).toMatchObject({
      merchant: 'Private shop',
      counterparty: 'Private counterparty',
    });
    const protectedLedger = new LedgerService(
      repo,
      accounts,
      categories,
      new IdempotencyService(db.service),
      counterparties,
      balanceBasis,
    );
    await protectedLedger.reverse(reversed.id, '1');

    while (await repo.migrateReversedTransactions(true)) {
      // Convert all batches in the test workspace.
    }
    const [stored] = await db.service.query(
      'SELECT amount_minor,description,financial_ciphertext FROM wallet.transactions WHERE id=$1',
      [reversed.id],
    );
    expect(stored.amount_minor).toBeNull();
    expect(stored.description).toBeNull();
    expect(stored.financial_ciphertext.v).toBe(2);

    const balanceBefore = await repo.balanceBefore(first, '2026-12-01');
    const summaryBefore = await repo.summary('2026-11-01', '2026-12-01');
    const monthlyBefore = await repo.monthlySummary('2026-11-01', '2026-12-01');
    const planningBefore = await repo.planningActuals('2026-11-01', '2026-12-01');
    const accountBefore = await accounts.find(first);
    while (await crypto.migrateDailyTotals(true)) {
      // Convert all recorded totals for this workspace.
    }
    const [daily] = await db.service.query(
      "SELECT amount_minor,inflow_minor,outflow_minor,amounts_ciphertext FROM wallet.ledger_daily_totals WHERE account_id=$1 AND transaction_date='2026-11-03'",
      [first],
    );
    expect(daily).toMatchObject({ amount_minor: null, inflow_minor: null, outflow_minor: null });
    expect(daily.amounts_ciphertext.v).toBe(2);
    expect(await repo.balanceBefore(first, '2026-12-01')).toBe(balanceBefore);
    const totalId = [first, '2026-11-03'];
    const changeCiphertext = (value: unknown) =>
      db.service.query(
        'UPDATE wallet.ledger_daily_totals SET amounts_ciphertext=$3 WHERE account_id=$1 AND transaction_date=$2',
        [...totalId, value],
      );
    await changeCiphertext({
      ...daily.amounts_ciphertext,
      data: Buffer.from('changed').toString('base64'),
    });
    await expect(repo.balanceBefore(first, '2026-12-01')).rejects.toThrow();
    await expect(accounts.find(first)).rejects.toThrow();
    await expect(new BalanceBasisRepository(db.service).state(first)).rejects.toThrow();
    await expect(repo.summary('2026-11-01', '2026-12-01')).rejects.toThrow();
    await expect(repo.monthlySummary('2026-11-01', '2026-12-01')).rejects.toThrow();
    await expect(repo.planningActuals('2026-11-01', '2026-12-01')).rejects.toThrow();
    await changeCiphertext(daily.amounts_ciphertext);

    expect(await repo.summary('2026-11-01', '2026-12-01')).toEqual(summaryBefore);
    expect(await repo.monthlySummary('2026-11-01', '2026-12-01')).toEqual(monthlyBefore);
    expect(await repo.planningActuals('2026-11-01', '2026-12-01')).toEqual(planningBefore);
    expect((await accounts.find(first)).balance).toBe(accountBefore.balance);
    expect((await new BalanceBasisRepository(db.service).state(first))?.balance).toBe(
      accountBefore.balance,
    );

    const expected = await db.service.query(
      `SELECT transaction_date::text AS day,account_id AS "accountId",transaction_type AS type,
              category_id AS "categoryId",sum(amount_minor)::text AS amount,
              sum(greatest(amount_minor,0))::text AS inflow,
              sum(greatest(-amount_minor,0))::text AS outflow,count(*)::text AS count
       FROM wallet.transactions WHERE reversed_at IS NULL
       GROUP BY transaction_date,account_id,transaction_type,category_id`,
    );
    const observed = (await readDailyTotals(db.service)).map(({ nextMonth: _, ...total }) => ({
      ...total,
      amount: String(total.amount),
      inflow: String(total.inflow),
      outflow: String(total.outflow),
      count: String(total.count),
    }));
    expect(observed).toHaveLength(expected.length);
    expect(observed).toEqual(expect.arrayContaining(expected));
    while (await crypto.migrateDailyTotals(false)) {
      // Restore the original storage mode.
    }
    expect(await repo.balanceBefore(first, '2026-12-01')).toBe(balanceBefore);

    while (await repo.migrateReversedTransactions(false)) {
      // Restore the original storage format.
    }
    const [restored] = await db.service.query(
      'SELECT amount_minor,description,reversed_at,merchant,counterparty FROM wallet.transactions WHERE id=$1',
      [reversed.id],
    );
    expect(Number(restored.amount_minor)).toBe(input.amount);
    expect(restored.description).toBe('Reversed private movement');
    expect(restored.reversed_at).toBeTruthy();
    expect(restored.merchant).toBe('Private shop');
    expect(restored.counterparty).toBe('Private counterparty');
    while (await repo.migrateTransactionLabels(false)) {
      // Restore any other label batches from the test workspace.
    }
  });
});

it('reseals a previously encrypted daily total before committing a movement edit', async () => {
  const input = {
    accountId: first,
    transactionDate: '2027-01-05',
    description: 'Reseal total',
    amount: -2300,
    transactionType: 'expense' as const,
  };

  const transaction = await db.forUser(db.user, async () => {
    const transaction = await ledger.create(input);
    while (await totalsCrypto.migrateDailyTotals(true)) {
      // Convert all pages in this workspace.
    }
    return transaction;
  });
  await db.forUser(db.user, async () => {
    const startingTotals = await readDailyTotals(db.service, [first], '2027-01-06');
    const sum = (rows: typeof startingTotals) =>
      rows.reduce((total, row) => total + row.amount, 0n);
    await db.service.runTransactionAction('transaction_updated', async () => {
      await ledger.update(transaction.id, { ...input, amount: -3800 }, String(transaction.version));
      expect(sum(await readDailyTotals(db.service, [first], '2027-01-06'))).toBe(
        sum(startingTotals) - 1500n,
      );
    });
    expect(sum(await readDailyTotals(db.service, [first], '2027-01-06'))).toBe(
      sum(startingTotals) - 1500n,
    );
  });
  await db.forUser(db.user, async () => {
    const [total] = await db.service.query(
      'SELECT amount_minor,amounts_ciphertext FROM wallet.ledger_daily_totals WHERE account_id=$1 AND transaction_date=$2',
      [first, input.transactionDate],
    );
    expect(total.amount_minor).toBeNull();
    const key = JSON.stringify([input.transactionDate, first, input.transactionType, null]);
    await expect(
      totalsCrypto.decrypt(
        db.service.workspaceId,
        'ledger-daily-total',
        key,
        total.amounts_ciphertext,
      ),
    ).resolves.toEqual(['-3800', '0', '3800']);
    expect(await db.service.query('SELECT id FROM wallet.daily_total_reseal_queue')).toHaveLength(
      0,
    );
    while (await totalsCrypto.migrateDailyTotals(false)) {
      // Restore the original storage mode for the shared fixtures.
    }
  });
});

it('creates encrypted daily groups and moves and removes their totals with the movement', async () => {
  const [workspace] = (
    await db.engine.query<{ id: string }>(
      'SELECT id FROM wallet.workspaces WHERE user_id=$1 AND is_default',
      [db.user],
    )
  ).rows;
  await db.engine.query('UPDATE wallet.workspaces SET encrypt_financial_writes=true WHERE id=$1', [
    workspace.id,
  ]);
  const readStoredTotals = () =>
    db.forUser(db.user, () =>
      db.service.query(
        `SELECT transaction_date::text AS day,amount_minor,amounts_ciphertext,entry_count::text AS count
         FROM wallet.ledger_daily_totals WHERE account_id=$1 AND transaction_date BETWEEN '2027-02-01' AND '2027-02-02'
         ORDER BY transaction_date`,
        [first],
      ),
    );

  try {
    const input = {
      accountId: first,
      transactionDate: '2027-02-01',
      description: 'Encrypted daily group',
      amount: -2300,
      transactionType: 'expense' as const,
    };
    const transaction = await db.forUser(db.user, async () => {
      const repo = new LedgerRepository(db.service);
      const start = await repo.balanceBefore(first, '2027-02-02');
      return db.service.runTransactionAction('transaction_created', async () => {
        const created = await ledger.create(input);
        expect(await repo.balanceBefore(first, '2027-02-02')).toBe(start - 2300);
        const [stored] = await db.service.query(
          'SELECT amount_minor,amount_ciphertext FROM wallet.transactions WHERE id=$1',
          [created.id],
        );
        expect(stored).toMatchObject({ amount_minor: null, amount_ciphertext: { v: 2 } });
        expect((await ledger.find(created.id)).amount).toBe(-2300);
        return created;
      });
    });
    expect(await readStoredTotals()).toEqual([
      { day: '2027-02-01', amount_minor: null, amounts_ciphertext: expect.any(Object), count: '1' },
    ]);
    const moved = await db.forUser(db.user, () =>
      ledger.update(
        transaction.id,
        { ...input, transactionDate: '2027-02-02', amount: -2500 },
        String(transaction.version),
      ),
    );
    expect(await readStoredTotals()).toEqual([
      { day: '2027-02-02', amount_minor: null, amounts_ciphertext: expect.any(Object), count: '1' },
    ]);
    await db.forUser(db.user, () => ledger.reverse(transaction.id, String(moved!.version)));
    expect(await readStoredTotals()).toEqual([]);
  } finally {
    await db.engine.query(
      'UPDATE wallet.workspaces SET encrypt_financial_writes=false WHERE id=$1',
      [workspace.id],
    );
  }
});

it('keeps a reclassified statement reserve in the balance and removes it from expenses', async () => {
  await db.forUser(db.user, async () => {
    const input = {
      accountId: first,
      transactionDate: '2027-06-19',
      description: 'Reserva por gasto Emergências',
      amount: -20,
      transactionType: 'expense' as const,
      sourceKind: 'account_statement' as const,
    };
    const original = await ledger.create(input, true);
    const balance = (await accounts.find(first)).balance;
    const before = await ledger.summary('2027-06-01', '2027-07-01');
    const updated = await ledger.update(
      original.id,
      { ...input, transactionType: 'transfer' },
      String(original.version),
    );
    expect(updated).toMatchObject({
      amount: -20,
      categoryId: null,
      transactionType: 'transfer',
      transferGroupId: null,
    });
    expect((await accounts.find(first)).balance).toBe(balance);
    expect((await ledger.summary('2027-06-01', '2027-07-01')).expense).toBe(before.expense - 20);
  });
});

it('caps refunds against an encrypted active amount and preserves net expenses', async () => {
  const [workspace] = (
    await db.engine.query<{ id: string }>(
      'SELECT id FROM wallet.workspaces WHERE user_id=$1 AND is_default',
      [db.user],
    )
  ).rows;
  await db.engine.query('UPDATE wallet.workspaces SET encrypt_financial_writes=true WHERE id=$1', [
    workspace.id,
  ]);
  try {
    await db.forUser(db.user, async () => {
      const repo = new LedgerRepository(db.service);
      const input = {
        accountId: first,
        description: 'Encrypted expense',
        transactionDate: '2027-02-18',
        amount: -2000,
        transactionType: 'expense' as const,
      };
      const original = await ledger.create(input);
      const refund = await ledger.create({
        ...input,
        description: 'Encrypted refund',
        amount: 750,
        categoryId: original.categoryId,
        refundOfId: original.id,
      });
      expect(await repo.refundedAmount(original.id)).toBe(750);
      const origins = await new ImportReconciliationRepository(db.service).refundOrigins(
        first,
        '2027-02-18',
      );
      expect(origins.find((origin) => origin.id === original.id)).toMatchObject({
        amount: -2000,
        remaining: 1250,
      });
      expect(
        (await repo.budgetActivity('2027-02-18', '2027-02-19')).find(
          (row) => row.accountId === first,
        )?.expense,
      ).toBe(1250);
      await expect(
        ledger.create({
          ...input,
          amount: 1300,
          categoryId: original.categoryId,
          refundOfId: original.id,
        }),
      ).rejects.toThrow('valor da operação original');
      await ledger.reverse(refund.id, String(refund.version));
      expect(await repo.refundedAmount(original.id)).toBe(0);
    });
  } finally {
    await db.engine.query(
      'UPDATE wallet.workspaces SET encrypt_financial_writes=false WHERE id=$1',
      [workspace.id],
    );
  }
});

it('rolls back the movement and total if a transaction action handler fails', async () => {
  const failed = db.service.onTransactionAction('transaction_created', () => {
    throw new Error('Action handler failed');
  });
  try {
    await expect(
      db.forUser(db.user, () =>
        ledger.create({
          accountId: first,
          transactionDate: '2027-03-05',
          description: 'Rejected event',
          amount: -1000,
          transactionType: 'expense',
        }),
      ),
    ).rejects.toThrow('Action handler failed');
  } finally {
    failed();
  }
  await db.forUser(db.user, async () => {
    expect(
      await db.service.query(
        "SELECT id FROM wallet.transactions WHERE description='Rejected event'",
      ),
    ).toHaveLength(0);
    expect(
      await db.service.query(
        "SELECT 1 FROM wallet.ledger_daily_totals WHERE transaction_date='2027-03-05' AND account_id=$1",
        [first],
      ),
    ).toHaveLength(0);
  });
});

it('applies an action to persisted totals once while exposing its pending balance inside the action', async () => {
  const day = '2027-04-10';
  const totals = () =>
    db.service.query(
      'SELECT amount_minor::text AS amount,entry_count::text AS count FROM wallet.ledger_daily_totals WHERE account_id=$1 AND transaction_date=$2',
      [first, day],
    );
  let dispatched = 0;
  const stop = db.service.onTransactionAction('transaction_created', async (event) => {
    dispatched++;
    expect(event.changes).toHaveLength(2);
    expect(await totals()).toEqual([{ amount: '-3600', count: '2' }]);
  });
  try {
    await db.forUser(db.user, async () => {
      const repo = new LedgerRepository(db.service);
      const start = await repo.balanceBefore(first, '2027-04-11');
      await db.service.runTransactionAction('transaction_created', async () => {
        for (const amount of [-1300, -2300])
          await ledger.create({
            accountId: first,
            transactionDate: day,
            description: 'Batch totals',
            amount,
            transactionType: 'expense',
          });
        expect(await totals()).toEqual([]);
        expect(await repo.balanceBefore(first, '2027-04-11')).toBe(start - 3600);
      });
      expect(await totals()).toEqual([{ amount: '-3600', count: '2' }]);
    });
    expect(dispatched).toBe(1);
  } finally {
    stop();
  }
});

it('keeps statement balances and items protected through reprocessing and confirmation', async () => {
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
    await db.forUser(db.user, async () => {
      const repo = new ImportsRepository(db.service);
      const openingBalance = (await accounts.find(first)).balance;
      const statement = { openingBalance, closingBalance: openingBalance + 500, items: [] };
      const id = await repo.create(first, 'protected-balances', 'statement.pdf', 'test', statement);
      const item = {
        sourceRow: 1,
        sourcePage: 1,
        transactionDate: '2027-03-01',
        description: 'Protected statement',
        amount: 500,
        balanceAfter: openingBalance + 500,
        transactionType: 'income' as const,
        sourceOperationId: 'protected-1',
      };
      await repo.addItem(id, item, false);
      const [original] = await repo.items(id);
      expect(original).toMatchObject({ description: item.description, amount: 500 });
      await repo.replaceUnconfirmedSource(
        id,
        { ...statement, closingBalance: openingBalance + 750 },
        [
          {
            ...item,
            id: original.id,
            selected: true,
            duplicateCandidate: false,
            categoryId: null,
            amount: 750,
            balanceAfter: openingBalance + 750,
          },
        ],
        'test-v2',
      );
      const preview = await imports.preview(id);
      expect(preview).toMatchObject({ openingBalance, closingBalance: openingBalance + 750 });
      await imports.confirm(id, preview.version, randomUUID());
      const [stored] = await db.service.query(
        'SELECT opening_balance_minor,closing_balance_minor,amounts_ciphertext FROM wallet.import_batches WHERE id=$1',
        [id],
      );
      expect(stored).toMatchObject({
        opening_balance_minor: null,
        closing_balance_minor: null,
        amounts_ciphertext: { v: 2 },
      });
      const [storedItem] = await db.service.query(
        'SELECT amount_minor,description,balance_after_minor,report_metadata,financial_ciphertext FROM wallet.import_items WHERE id=$1',
        [original.id],
      );
      expect(storedItem).toMatchObject({
        amount_minor: null,
        description: null,
        balance_after_minor: null,
        report_metadata: null,
        financial_ciphertext: { v: 2 },
      });
      const reconciliation = new ImportReconciliationRepository(db.service);
      const candidates = await reconciliation.candidates(
        first,
        ['protected-1'],
        '2027-03-01',
        '2027-03-01',
      );
      expect(candidates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reference: 'protected-1',
            amount: 750,
            modified: false,
            source: expect.objectContaining({
              description: item.description,
              balance: openingBalance + 750,
            }),
          }),
        ]),
      );
      const matched = candidates.find((candidate) => candidate.reference === 'protected-1')!;
      const ledgerRepository = new LedgerRepository(db.service);
      const evidence = matched.source!;
      await ledgerRepository.recordEvidence(matched.id, first, evidence);
      const [storedTransaction] = await db.service.query(
        'SELECT description,description_ciphertext,amount_minor,amount_ciphertext FROM wallet.transactions WHERE id=$1',
        [matched.id],
      );
      expect(storedTransaction).toMatchObject({
        description: null,
        description_ciphertext: { v: 2 },
        amount_minor: null,
        amount_ciphertext: { v: 2 },
      });
      const [storedEvidence] = await db.service.query(
        'SELECT source_data,source_ciphertext FROM wallet.transaction_sources WHERE transaction_id=$1',
        [matched.id],
      );
      expect(storedEvidence.source_data).toEqual({
        reportType: 'account_statement',
        reference: 'protected-1',
        date: '2027-03-01',
      });
      expect(storedEvidence.source_ciphertext).toMatchObject({ v: 2 });
      expect(await ledgerRepository.evidence(matched.id)).toContainEqual(
        expect.objectContaining(evidence),
      );
      const filtered = await ledgerRepository.list({
        accountId: first,
        search: 'protected statement',
        reconciliation: 'reconciled',
        limit: 10,
      });
      expect(filtered.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: matched.id,
            description: item.description,
            reconciliationStatus: 'reconciled',
          }),
        ]),
      );
      expect(
        (await reconciliation.candidates(first, ['protected-1'], '2027-03-01', '2027-03-01')).find(
          (candidate) => candidate.id === matched.id,
        )?.evidence[0].data,
      ).toMatchObject(evidence);
      const balanceBasis = new BalanceBasisRepository(db.service);
      expect(await balanceBasis.coveredMismatch(first, '2027-03-01')).toBe(false);
      const reference = await new BalanceBasisRepository(db.service).statement(first, id);
      expect(reference).toMatchObject({ opening: openingBalance, complete: true });
      await ledgerRepository.update(matched.id, {
        accountId: first,
        transactionDate: '2027-03-01',
        amount: 700,
        description: 'Edited protected statement',
        transactionType: 'income',
      });
      expect(await balanceBasis.coveredMismatch(first, '2027-03-01')).toBe(true);
      expect(await ledgerRepository.find(matched.id)).toMatchObject({
        description: 'Edited protected statement',
        reconciliationStatus: 'pending',
      });
    });
  } finally {
    await db.engine.query(
      'UPDATE wallet.workspaces SET encrypt_financial_writes=false WHERE id=$1',
      [workspace.id],
    );
  }
});
