import { BalanceBasisService } from '../../accounts/services/balance-basis.service.js';
import { BalanceBasisRepository } from '../../accounts/repositories/balance-basis.repository.js';
import { CounterpartiesService } from '../../counterparties/services/counterparties.service.js';
import { CounterpartiesRepository } from '../../counterparties/repositories/counterparties.repository.js';
import { ImportReconciliationService } from '../services/import-reconciliation.service.js';
import { ImportReconciliationRepository } from '../repositories/import-reconciliation.repository.js';
import { ImportReprocessingService } from '../services/import-reprocessing.service.js';
import { csvFixture, sampleRows } from './tabular-fixture.js';
import { extractMercadoPagoStatement } from '../parsers/mercado-pago/extract-statement.js';
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestDatabase } from '../../../../test/database-harness.js';
import { AccountsService } from '../../accounts/services/accounts.service.js';
import { AccountsRepository } from '../../accounts/repositories/accounts.repository.js';
import { CategoriesService } from '../../categories/services/categories.service.js';
import { CategoriesRepository } from '../../categories/repositories/categories.repository.js';
import { LedgerService } from '../../ledger/services/ledger.service.js';
import { LedgerRepository } from '../../ledger/repositories/ledger.repository.js';
import { IdempotencyService } from '../../ledger/services/idempotency.service.js';
import { ImportsService } from '../services/imports.service.js';
import { ImportsRepository } from '../repositories/imports.repository.js';
const db = new TestDatabase();
const balanceBasis = new BalanceBasisService(new BalanceBasisRepository(db.service));
const accounts = new AccountsService(new AccountsRepository(db.service));
const categories = new CategoriesService(new CategoriesRepository(db.service));
const receipts = new IdempotencyService(db.service);
const counterparties = new CounterpartiesService(
  new CounterpartiesRepository(db.service),
  accounts,
  categories,
);
const ledger = new LedgerService(
  new LedgerRepository(db.service),
  accounts,
  categories,
  receipts,
  counterparties,
  balanceBasis,
);
const imports = new ImportsService(
  new ImportsRepository(db.service),
  accounts,
  ledger,
  receipts,
  categories,
  ledger,
  new ImportReconciliationService(new ImportReconciliationRepository(db.service)),
  counterparties,
  balanceBasis,
);
let account: string, batch: string;
beforeAll(async () => {
  await db.initialize();
  account = (
    await db.forUser(db.user, () =>
      accounts.create({
        name: 'MP',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 0,
        openingDate: '2026-10-23',
      }),
    )
  ).id;
});
afterAll(() => db.close());
describe('Older statements and consultation history', () => {
  it('opens an old statement for review without changing an empty account', async () => {
    const preview = await db.forUser(db.user, () =>
      imports.upload(account, Buffer.from('synthetic-history'), 'history.pdf', {
        openingBalance: 5000,
        closingBalance: 4000,
        items: [
          {
            sourceRow: 1,
            sourcePage: 1,
            transactionDate: '2026-01-05',
            description: 'Purchase',
            sourceOperationId: 'historical-op',
            amount: -1000,
            balanceAfter: 4000,
          },
        ],
      }),
    );
    batch = preview.id;
    expect(preview.openingDateMismatch).toBe(true);
    expect(preview.statementStartDate).toBe('2026-01-05');
    expect((await db.forUser(db.user, () => accounts.find(account))).balance).toBe(0);
    expect(preview.willInitializeOpening).toBe(true);
  });
  it('retains history without transactions and returns the same uploaded file', async () => {
    const history = await db.forUser(db.user, () => imports.retainHistory(batch, 1));
    expect(history.status).toBe('history');
    expect(history.items).toHaveLength(1);
    expect(await db.forUser(db.user, () => ledger.exportRecords())).toEqual([]);
    const repeated = await db.forUser(db.user, () =>
      imports.upload(account, Buffer.from('synthetic-history'), 'history.pdf', {
        openingBalance: 0,
        closingBalance: 0,
        items: [],
      }),
    );
    expect(repeated.id).toBe(batch);
    expect(repeated.status).toBe('history');
    await expect(
      db.forUser(db.user, () => imports.confirm(batch, history.version, 'history-confirm')),
    ).rejects.toThrow('revisão');
    await expect(db.forUser(db.other, () => imports.preview(batch))).rejects.toThrow(
      'não encontrada',
    );
  });
  it('reopens through explicit review and preserves saved history through expiry cleanup', async () => {
    const history = await db.forUser(db.user, () => imports.preview(batch));
    const draft = await db.forUser(db.user, () => imports.reopenHistory(batch, history.version));
    expect(draft.status).toBe('draft');
    expect(draft.version).toBe(history.version + 1);
    await db.engine.query(
      "UPDATE wallet.import_batches SET expires_at=now()-interval '2 days' WHERE id=$1",
      [batch],
    );
    await db.engine.exec(
      "DELETE FROM wallet.import_batches WHERE status='draft' AND history_saved_at IS NULL AND expires_at<now()",
    );
    expect((await db.forUser(db.user, () => imports.preview(batch))).items).toHaveLength(1);
    expect(
      (await db.forUser(db.user, () => imports.retainHistory(batch, draft.version))).status,
    ).toBe('history');
  });
  it('requires actual reconciliation before historical movements enter the account', async () => {
    const history = await db.forUser(db.user, () => imports.preview(batch));
    let draft = await db.forUser(db.user, () => imports.reopenHistory(batch, history.version));
    const current = await db.forUser(db.user, () => accounts.find(account));
    await db.forUser(db.user, () =>
      accounts.update(
        account,
        { ...current, openingDate: '2026-01-05', openingBalance: 5000 },
        String(current.version),
      ),
    );
    draft = await db.forUser(db.user, () => imports.classify(batch, draft.version));
    expect(draft.openingDateMismatch).toBe(false);
    expect(draft.openingMismatch).toBe(false);
    await db.forUser(db.user, () => imports.confirm(batch, draft.version, 'integrate-history'));
    expect((await db.forUser(db.user, () => accounts.find(account))).balance).toBe(4000);
    expect(
      await db.forUser(db.user, () => ledger.summary('2026-01-01', '2026-02-01')),
    ).toMatchObject({ expense: 1000 });
    await expect(
      db.forUser(db.user, async () => {
        const fresh = await accounts.find(account);
        return accounts.update(
          account,
          { ...fresh, openingDate: '2025-01-01' },
          String(fresh.version),
        );
      }),
    ).rejects.toThrow('reconciliação');
  });
});

describe('Overlapping account reports in different formats', () => {
  it('preserves format provenance and flags existing movements across PDF, CSV and XLSX', async () => {
    const accountId = (
      await db.forUser(db.user, () =>
        accounts.create({
          name: 'Formats',
          institution: 'mercado_pago',
          type: 'checking',
          openingBalance: 10000,
          openingDate: '2026-10-01',
        }),
      )
    ).id;
    const statement = {
      openingBalance: 10000,
      closingBalance: 10030,
      items: [
        {
          sourceRow: 1,
          sourcePage: 1,
          transactionDate: '2026-10-02',
          description: 'Rendimentos',
          sourceOperationId: 'shared-reference',
          amount: 10,
          balanceAfter: 10010,
        },
        {
          sourceRow: 2,
          sourcePage: 1,
          transactionDate: '2026-10-02',
          description: 'Rendimentos',
          sourceOperationId: 'shared-reference',
          amount: 20,
          balanceAfter: 10030,
        },
      ],
    };
    const pdf = await db.forUser(db.user, () =>
      imports.upload(accountId, Buffer.from('pdf'), 'synthetic.pdf', {
        ...statement,
        sourceFormat: 'pdf',
      }),
    );
    await db.forUser(db.user, () => imports.confirm(pdf.id, pdf.version, 'formats-pdf'));
    for (const format of ['csv', 'xlsx'] as const) {
      const preview = await db.forUser(db.user, () =>
        imports.upload(accountId, Buffer.from(format), `synthetic.${format}`, {
          ...statement,
          sourceFormat: format,
        }),
      );
      expect(preview.sourceFormat).toBe(format);
      expect(preview.items).toHaveLength(2);
      expect(preview.items.every((item) => item.duplicateCandidate && !item.selected)).toBe(true);
      const stored = await db.forUser(db.user, () => imports.get(preview.id));
      expect(stored.mapper_version).toBe(`mercado-pago/account-${format}/2`);
      const repeated = await db.forUser(db.user, () =>
        imports.upload(accountId, Buffer.from(format), `another-name.${format}`, {
          ...statement,
          sourceFormat: format,
        }),
      );
      expect(repeated.id).toBe(preview.id);
    }
    expect((await db.forUser(db.user, () => accounts.find(accountId))).balance).toBe(10030);
    expect(
      (await db.forUser(db.user, () => ledger.exportRecords())).filter(
        (t) => t.accountId === accountId,
      ),
    ).toHaveLength(2);
  });
});

it('automatically locks overlapping drafts after confirmation and preserves legitimate repeated references', async () => {
  const accountId = (
    await db.forUser(db.user, () =>
      accounts.create({
        name: 'Dedup account',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 10000,
        openingDate: '2026-10-23',
      }),
    )
  ).id;
  const firstRow = {
    sourceRow: 1,
    sourcePage: 1,
    transactionDate: '2026-10-23',
    description: 'Same purchase',
    sourceOperationId: 'repeated-ref',
    amount: -1000,
    balanceAfter: 9000,
  };
  const parsed = {
    openingBalance: 10000,
    closingBalance: 8000,
    items: [firstRow, { ...firstRow, sourceRow: 2, balanceAfter: 8000 }],
  };
  const first = await db.forUser(db.user, () =>
    imports.upload(accountId, Buffer.from('dedup-first'), 'first.pdf', parsed),
  );
  const second = await db.forUser(db.user, () =>
    imports.upload(accountId, Buffer.from('dedup-second'), 'second.csv', {
      ...parsed,
      sourceFormat: 'csv',
    }),
  );
  expect(first.items.every((i) => !i.duplicateLocked)).toBe(true);
  expect(second.items.every((i) => !i.duplicateLocked)).toBe(true);
  const classified = await db.forUser(db.user, () => imports.classify(first.id, first.version));
  await db.forUser(db.user, () =>
    imports.confirm(first.id, classified.version, 'dedup-first-confirm'),
  );
  expect(
    (await db.forUser(db.user, () => imports.preview(first.id))).items.every(
      (i) => !i.duplicateLocked,
    ),
  ).toBe(true);
  const refreshed = await db.forUser(db.user, () => imports.preview(second.id));
  expect(refreshed.items.every((i) => i.duplicateLocked && !i.selected)).toBe(true);
  await expect(
    db.forUser(db.user, () =>
      imports.review(
        second.id,
        refreshed.items[0].id,
        { selected: true, transactionType: 'expense' },
        String(refreshed.version),
      ),
    ),
  ).rejects.toThrow('duplicata');
  const receipt = await db.forUser(db.user, () =>
    imports.confirm(second.id, refreshed.version, 'dedup-second-confirm'),
  );
  expect(receipt).toMatchObject({ count: 0, skippedDuplicates: 2 });
  expect((await db.forUser(db.user, () => accounts.find(accountId))).balance).toBe(8000);
  const transactions = await db.forUser(db.user, () => ledger.list({ limit: 50, accountId }));
  expect(transactions.items).toHaveLength(2);
  const entry = transactions.items[0];
  await db.forUser(db.user, () =>
    ledger.update(
      entry.id,
      {
        accountId,
        amount: -1200,
        description: 'Corrected',
        transactionDate: '2026-10-24',
        transactionType: 'expense',
      },
      String(entry.version),
    ),
  );
  const afterEdit = await db.forUser(db.user, () =>
    imports.upload(accountId, Buffer.from('dedup-third'), 'third.pdf', parsed),
  );
  expect(afterEdit.items.every((i) => i.duplicateLocked)).toBe(true);
  await db.forUser(db.user, () => ledger.reverse(entry.id, String(entry.version + 1)));
  const afterReversal = await db.forUser(db.user, () => imports.preview(afterEdit.id));
  expect(afterReversal.items.filter((i) => i.duplicateLocked)).toHaveLength(1);
});

it('classifies old drafts automatically and guides later statements to unfinished prior periods without rewriting account opening', async () => {
  const accountId = (
    await db.forUser(db.user, () =>
      accounts.create({
        name: 'Monthly sequence',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 10000,
        openingDate: '2026-08-01',
      }),
    )
  ).id;
  const source = (date: string, opening: number, amount: number, description: string) => ({
    openingBalance: opening,
    closingBalance: opening + amount,
    items: [
      {
        sourceRow: 1,
        sourcePage: 1,
        transactionDate: date,
        sourceOperationId: date,
        description,
        amount,
        balanceAfter: opening + amount,
      },
    ],
  });
  const august = await db.forUser(db.user, () =>
    imports.upload(
      accountId,
      Buffer.from('sequence-august'),
      'august.pdf',
      source('2026-08-01', 10000, 2000, 'Received payment'),
    ),
  );
  expect(august.items[0].transactionType).toBe('income');
  await db.forUser(db.user, () => imports.confirm(august.id, august.version, 'sequence-august'));
  const september = await db.forUser(db.user, () =>
    imports.upload(
      accountId,
      Buffer.from('sequence-september'),
      'september.pdf',
      source('2026-09-01', 12000, 1000, 'Received payment'),
    ),
  );
  // Emulate a draft created by mapper v1 before automatic direction classification.
  await db.forUser(db.user, () =>
    db.service.query(
      "UPDATE wallet.import_items SET transaction_type='unclassified' WHERE batch_id=$1",
      [september.id],
    ),
  );
  const oldDraft = await db.forUser(db.user, () => imports.preview(september.id));
  expect(oldDraft.items[0].transactionType).toBe('income');
  const october = await db.forUser(db.user, () =>
    imports.upload(
      accountId,
      Buffer.from('sequence-october'),
      'october.pdf',
      source('2026-10-01', 13000, -100, 'Purchase'),
    ),
  );
  expect(october.openingMismatch).toBe(true);
  expect(october.openingDifference).toBe(1000);
  expect(october.canAdjustOpeningPosition).toBe(false);
  expect(october.previousImports).toEqual([
    expect.objectContaining({ id: september.id, status: 'draft' }),
  ]);
  await db.forUser(db.user, () =>
    imports.confirm(october.id, october.version, 'sequence-early-october'),
  );
  expect((await db.forUser(db.user, () => accounts.find(accountId))).openingBalance).toBe(11000);
  const history = await db.forUser(db.user, () =>
    imports.retainHistory(september.id, september.version),
  );
  expect(
    (await db.forUser(db.user, () => imports.preview(october.id))).previousImports[0].status,
  ).toBe('history');
  const reopened = await db.forUser(db.user, () =>
    imports.reopenHistory(september.id, history.version),
  );
  await db.forUser(db.user, () =>
    imports.confirm(september.id, reopened.version, 'sequence-september'),
  );
  const receipt = await db.forUser(db.user, () => imports.preview(september.id));
  expect(receipt.items[0].transactionType).toBe('income');
  const refreshed = await db.forUser(db.user, () => imports.preview(october.id));
  expect(refreshed.openingMismatch).toBe(false);
  expect(refreshed.previousImports).toEqual([]);
  expect(refreshed.items[0].transactionType).toBe('expense');
  await db.forUser(db.user, () =>
    imports.confirm(october.id, refreshed.version, 'sequence-october'),
  );
  const account = await db.forUser(db.user, () => accounts.find(accountId));
  expect(account.openingBalance).toBe(10000);
  expect(account.openingDate).toBe('2026-08-01');
  expect(account.balance).toBe(12900);
});
it('preserves explicit financial reviews while applying direction defaults to remaining legacy draft items', async () => {
  const accountId = (
    await db.forUser(db.user, () =>
      accounts.create({
        name: 'Legacy classifications',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 10000,
        openingDate: '2026-10-01',
      }),
    )
  ).id;
  const preview = await db.forUser(db.user, () =>
    imports.upload(accountId, Buffer.from('legacy-classifications'), 'legacy.pdf', {
      openingBalance: 10000,
      closingBalance: 9800,
      items: [
        {
          sourceRow: 1,
          sourcePage: 1,
          transactionDate: '2026-10-01',
          description: 'Own transfer',
          sourceOperationId: 'legacy-one',
          amount: -100,
          balanceAfter: 9900,
        },
        {
          sourceRow: 2,
          sourcePage: 1,
          transactionDate: '2026-10-01',
          description: 'Purchase',
          sourceOperationId: 'legacy-two',
          amount: -100,
          balanceAfter: 9800,
        },
      ],
    }),
  );
  await db.forUser(db.user, async () => {
    await db.service.query(
      "UPDATE wallet.import_items SET transaction_type=CASE WHEN source_row=1 THEN 'transfer' ELSE 'unclassified' END WHERE batch_id=$1",
      [preview.id],
    );
  });
  const refreshed = await db.forUser(db.user, () => imports.preview(preview.id));
  expect(refreshed.items.map((item) => item.transactionType)).toEqual(['transfer', 'expense']);
  await db.forUser(db.user, () =>
    imports.confirm(preview.id, refreshed.version, 'legacy-classifications'),
  );
  expect(
    (await db.forUser(db.user, () => imports.preview(preview.id))).items.map(
      (item) => item.transactionType,
    ),
  ).toEqual(['transfer', 'expense']);
});

const reprocessing = new ImportReprocessingService(
  new ImportsRepository(db.service),
  imports,
  accounts,
);
it('reprocesses expired drafts while preserving choices, then explicitly resets reserve classifications without financial writes', async () => {
  const accountId = (
    await db.forUser(db.user, () =>
      accounts.create({
        name: 'Reprocessing',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 5000,
        openingDate: '2026-10-01',
      }),
    )
  ).id;
  const category = (
    await db.forUser(db.user, () =>
      categories.save({ name: 'Reprocessing expense', type: 'expense', color: '#5ee9b5' }),
    )
  ).id;
  const statement = {
    openingBalance: 5000,
    closingBalance: 3500,
    items: [
      {
        sourceRow: 1,
        sourcePage: 1,
        transactionDate: '2026-10-01',
        description: 'Dinheiro reservado Emergency',
        amount: -1000,
        balanceAfter: 4000,
        sourceOperationId: 'reserve-reprocess',
      },
      {
        sourceRow: 2,
        sourcePage: 1,
        transactionDate: '2026-10-01',
        description: 'Purchase',
        amount: -500,
        balanceAfter: 3500,
        sourceOperationId: 'payment-reprocess',
      },
    ],
  };
  const draft = await db.forUser(db.user, () =>
    imports.upload(accountId, Buffer.from('reprocess-saved'), 'saved.pdf', statement),
  );
  const reviewed = await db.forUser(db.user, () =>
    imports.review(
      draft.id,
      draft.items[0].id,
      { transactionType: 'expense', selected: false, categoryId: category },
      String(draft.version),
    ),
  );
  await db.forUser(db.user, async () => {
    await db.service.query(
      "UPDATE wallet.import_items SET transaction_type='unclassified' WHERE batch_id=$1 AND source_row=2",
      [draft.id],
    );
    await db.service.query(
      "UPDATE wallet.import_batches SET expires_at=now()-interval '1 hour' WHERE id=$1",
      [draft.id],
    );
  });
  const preserved = await db.forUser(db.user, () =>
    reprocessing.reprocess(draft.id, reviewed.version),
  );
  expect(preserved.version).toBe(reviewed.version + 1);
  expect(new Date(preserved.expiresAt).getTime()).toBeGreaterThan(Date.now());
  expect(preserved.items[0]).toMatchObject({
    id: draft.items[0].id,
    transactionType: 'expense',
    selected: false,
    categoryId: category,
  });
  expect(preserved.items[1]).toMatchObject({ id: draft.items[1].id, transactionType: 'expense' });
  const reset = await db.forUser(db.user, () =>
    reprocessing.reprocess(draft.id, preserved.version, { resetClassification: true }),
  );
  expect(reset.items[0]).toMatchObject({
    id: draft.items[0].id,
    transactionType: 'transfer',
    categoryId: null,
    selected: false,
  });
  expect((await db.forUser(db.user, () => accounts.find(accountId))).balance).toBe(5000);
  expect(
    (await db.forUser(db.user, () => ledger.exportRecords())).filter(
      (item) => item.accountId === accountId,
    ),
  ).toEqual([]);
});
it('rereads only the same source file and rejects stale versions, foreign scopes and confirmed receipts', async () => {
  const accountId = (
    await db.forUser(db.user, () =>
      accounts.create({
        name: 'Reread',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 10000,
        openingDate: '2026-10-01',
      }),
    )
  ).id;
  const buffer = csvFixture(sampleRows),
    statement = await extractMercadoPagoStatement(buffer, 'reread.csv');
  const draft = await db.forUser(db.user, () =>
    imports.upload(accountId, buffer, 'reread.csv', statement),
  );
  await expect(
    db.forUser(db.other, () => reprocessing.reprocess(draft.id, draft.version)),
  ).rejects.toThrow('não encontrada');
  await expect(
    db.forUser(db.user, () =>
      reprocessing.validateSource(draft.id, draft.version, Buffer.from('different')),
    ),
  ).rejects.toThrow('mesmo arquivo');
  await expect(
    db.forUser(db.user, () => reprocessing.reprocess(draft.id, draft.version + 1)),
  ).rejects.toThrow();
  const reread = await db.forUser(db.user, () =>
    reprocessing.reprocess(draft.id, draft.version, { source: { buffer, statement } }),
  );
  expect(reread.items.map((item) => item.id)).toEqual(draft.items.map((item) => item.id));
  expect(reread.items).toContainEqual(
    expect.objectContaining({ pocketMovement: true, pocketId: null, transactionType: 'transfer' }),
  );
  await db.forUser(db.user, () => imports.confirm(draft.id, reread.version, 'reprocess-confirmed'));
  const movements = await db.forUser(db.user, () => ledger.exportRecords());
  expect(movements).toContainEqual(
    expect.objectContaining({
      accountId,
      description: 'Dinheiro reservado Reserva',
      transactionType: 'transfer',
      transferGroupId: null,
    }),
  );
  const receipt = await db.forUser(db.user, () => imports.preview(draft.id));
  expect(receipt.canReprocess).toBe(false);
  const balance = (await db.forUser(db.user, () => accounts.find(accountId))).balance;
  await expect(
    db.forUser(db.user, () => reprocessing.reprocess(draft.id, receipt.version)),
  ).rejects.toThrow('já confirmados');
  expect((await db.forUser(db.user, () => accounts.find(accountId))).balance).toBe(balance);
  expect((await db.forUser(db.user, () => imports.preview(draft.id))).version).toBe(
    receipt.version,
  );
  await db.forUser(db.user, () => imports.reverse(draft.id, String(receipt.version)));
  const reversed = await db.forUser(db.user, () => imports.preview(draft.id));
  await expect(
    db.forUser(db.user, () => reprocessing.reprocess(draft.id, reversed.version)),
  ).rejects.toThrow('já confirmados');
});
it('recalculates duplicate locks when another draft is confirmed before reprocessing', async () => {
  const accountId = (
    await db.forUser(db.user, () =>
      accounts.create({
        name: 'Duplicate reprocessing',
        institution: 'mercado_pago',
        type: 'checking',
        openingBalance: 10000,
        openingDate: '2026-10-01',
      }),
    )
  ).id;
  const statement = {
    openingBalance: 10000,
    closingBalance: 9900,
    items: [
      {
        sourceRow: 1,
        sourcePage: 1,
        transactionDate: '2026-10-01',
        description: 'Purchase',
        amount: -100,
        balanceAfter: 9900,
        sourceOperationId: 'reprocess-duplicate',
      },
    ],
  };
  const first = await db.forUser(db.user, () =>
    imports.upload(accountId, Buffer.from('dedup-reprocess-first'), 'first.pdf', statement),
  );
  const second = await db.forUser(db.user, () =>
    imports.upload(accountId, Buffer.from('dedup-reprocess-second'), 'second.pdf', statement),
  );
  await db.forUser(db.user, () => imports.confirm(first.id, first.version, 'dedup-reprocess'));
  const result = await db.forUser(db.user, () => reprocessing.reprocess(second.id, second.version));
  expect(result.items[0]).toMatchObject({
    selected: false,
    duplicateLocked: true,
    duplicateReason: 'recorded',
  });
  expect((await db.forUser(db.user, () => accounts.find(accountId))).balance).toBe(9900);
});

it('reprocesses and confirms BB CSV without merging repeated documents or accepting the wrong bank', async () => {
  const bb = await db.forUser(db.user, () =>
    accounts.create({
      name: 'BB synthetic',
      institution: 'banco_do_brasil',
      type: 'checking',
      openingBalance: 0,
      openingDate: '2026-10-01',
    }),
  );
  const buffer = Buffer.from(
    '"Data","Lançamento","Detalhes","N° documento","Valor","Tipo Lançamento"\n"30/09/2026","Saldo Anterior","","","0,00",""\n"05/10/2026","Pix - Recebido","Origem exemplo","123","20,00","Entrada"\n"06/10/2026","Transferência enviada","Destino exemplo","456","-5,00","Saída"\n"06/10/2026","Transferência enviada","Destino exemplo","456","-2,00","Saída"\n"06/10/2026","Saldo do dia","","","13,00",""\n"31/10/2026","S A L D O","","","13,00",""',
  );
  const statement = await imports.extract(db.user, buffer, 'bb.csv', 'banco_do_brasil');
  await expect(
    db.forUser(db.user, () => imports.upload(account, buffer, 'bb.csv', statement)),
  ).rejects.toThrow('instituição');
  const preview = await db.forUser(db.user, () =>
    imports.upload(bb.id, buffer, 'bb.csv', statement),
  );
  expect(preview.items).toHaveLength(3);
  expect(preview.institution).toBe('banco_do_brasil');
  const reprocessor = new ImportReprocessingService(
    new ImportsRepository(db.service),
    imports,
    accounts,
  );
  const updated = await db.forUser(db.user, () =>
    reprocessor.reprocess(preview.id, preview.version),
  );
  expect(updated.items.map((item) => item.transactionType)).toEqual([
    'income',
    'expense',
    'expense',
  ]);
  await db.forUser(db.user, () =>
    imports.confirm(updated.id, updated.version, 'confirm-bb-synthetic'),
  );
  expect((await db.forUser(db.user, () => accounts.find(bb.id))).balance).toBe(1300);
  const transactions = (await db.forUser(db.user, () => ledger.exportRecords())).filter(
    (item) => item.accountId === bb.id,
  );
  expect(transactions).toHaveLength(3);
  expect(
    transactions.every((item) =>
      item.sourceEvidence?.some((proof) => proof.institution === 'banco_do_brasil'),
    ),
  ).toBe(true);
  const repeated = await db.forUser(db.user, () =>
    imports.upload(bb.id, buffer, 'bb.csv', statement),
  );
  expect(repeated.id).toBe(updated.id);
});

it('detects mixed source periods and invoice months independently from the selected UI month', async () => {
  const csv = Buffer.from(
    'Data de Compra;Nome no Cartão;Final do Cartão;Categoria;Descrição;Parcela;Valor (em US$);Cotação (em R$);Valor (em R$)\n01/10/2026;Exemplo;1234;-;Compra exemplo;Única;0;0;50.00',
  );
  const invoice = await imports.detect(db.user, csv, 'Fatura_2026-11-05.csv', '2026-01');
  expect(invoice).toMatchObject({
    kind: 'card_invoice',
    institution: 'c6',
    automaticMonth: '2026-11',
    monthSource: 'filename',
  });
  const statement = await imports.detect(db.user, csvFixture(sampleRows), 'account.csv', '2026-01');
  expect(statement).toMatchObject({ kind: 'account_statement', institution: 'mercado_pago' });
  expect('months' in statement ? statement.months : []).toEqual(['2026-10']);
});

it('recognizes only unique full refunds and flags unresolved refunds', async () => {
  const run = <T>(fn: () => Promise<T>) => db.forUser(db.user, fn);
  const a = await run(() =>
    accounts.create({
      name: 'Statement recognition',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 10000,
      openingDate: '2026-01-01',
    }),
  );
  const payment = await run(() =>
    ledger.create({
      accountId: a.id,
      transactionType: 'expense',
      description: 'Pagamento GOOGLE BRASIL',
      transactionDate: '2026-01-01',
      amount: -5390,
    }),
  );
  const upload = (name: string, amount: number, description: string) =>
    run(() =>
      imports.upload(a.id, Buffer.from(name), name + '.csv', {
        openingBalance: 4610,
        closingBalance: 4610 + amount,
        items: [
          {
            sourceRow: 1,
            sourcePage: 1,
            transactionDate: '2026-01-03',
            description,
            amount,
            balanceAfter: 4610 + amount,
            sourceOperationId: name,
          },
        ],
      }),
    );
  const refund = await upload('refund-check', 5390, 'Reembolso de pagamento GOOGLE BRASIL');
  expect(refund.items[0]).toMatchObject({
    action: 'create',
    transactionType: 'expense',
    refundOfId: payment.id,
  });
  await run(() => imports.confirm(refund.id, refund.version, 'refund-confirm-auto'));
  expect((await run(() => accounts.find(a.id))).balance).toBe(10000);
  const unknown = await upload('unknown-refund', 400, 'Reembolso de pagamento');
  expect(unknown.items[0].action).toBe('review');
});
it('links a refund within the same statement and neutralizes historical pocket charges on closure', async () => {
  const run = <T>(fn: () => Promise<T>) => db.forUser(db.user, fn);
  const a = await run(() =>
    accounts.create({
      name: 'Monthly replacement',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 10000,
      openingDate: '2026-01-01',
    }),
  );
  const movements = [
    ['Pagamento Loja Teste', -1300],
    ['Reembolso de pagamento Loja Teste', 1300],
    ['Reserva por gasto Emergências', -20],
  ] as const;
  let balance = 10000;
  const items = movements.map(([description, amount], i) => ({
    sourceRow: i + 1,
    sourcePage: 1,
    transactionDate: '2026-01-0' + (i + 1),
    description,
    amount,
    balanceAfter: (balance += amount),
    sourceOperationId: 'op' + i,
  }));
  const draft = await run(() =>
    imports.upload(a.id, Buffer.from('monthly closure'), 'monthly.csv', {
      openingBalance: 10000,
      closingBalance: balance,
      items,
    }),
  );
  expect(draft.items[1].refundItemId).toBe(draft.items[0].id);
  await run(() => imports.confirm(draft.id, draft.version, 'monthly-confirm'));
  const records = (await run(() => ledger.exportRecords())).filter((r) => r.accountId === a.id);
  expect(records.find((r) => r.amount > 0)?.refundOfId).toBe(
    records.find((r) => r.amount === -1300)?.id,
  );
  const pocket = records.find((r) => r.amount === -20)!;
  await run(() =>
    db.service.runTransactionAction('transaction_classified', () =>
      db.service.query(
        "UPDATE wallet.transactions SET transaction_type='expense',category_choice_explicit=false WHERE id=$1",
        [pocket.id],
      ),
    ),
  );
  const check = await run(() => imports.monthClosure(draft.id, '2026-01'));
  expect(check).toMatchObject({ neutral: 1, annul: [], missing: [] });
  await run(() =>
    imports.monthClosure(draft.id, '2026-01', check.token, {
      fullMonthConfirmed: true,
      coverageStart: '2026-01-01',
      coverageEnd: '2026-01-31',
    }),
  );
  expect((await run(() => ledger.find(pocket.id))).transactionType).toBe('transfer');
  expect((await run(() => accounts.find(a.id))).balance).toBe(9980);
  const incomplete = await run(() =>
    imports.upload(a.id, Buffer.from('missing refund'), 'partial.csv', {
      openingBalance: 10000,
      closingBalance: balance,
      items: [items[2]],
    }),
  );
  const unsafe = await run(() => imports.monthClosure(incomplete.id, '2026-01'));
  expect(unsafe.blocked).toHaveLength(2);
  await expect(
    run(() => imports.monthClosure(incomplete.id, '2026-01', unsafe.token)),
  ).rejects.toThrow(/vínculos/);
  expect((await run(() => imports.preview(draft.id))).closedMonth).toBe('2026-01');
});

it('keeps ambiguous Pix out of automatic classification and uses manual history for merchants', async () => {
  const run = <T>(fn: () => Promise<T>) => db.forUser(db.user, fn);
  const a = await run(() =>
    accounts.create({
      name: 'History learning',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 10000,
      openingDate: '2026-01-01',
    }),
  );
  const category = await run(() =>
    categories.save({ name: 'History market', type: 'expense', color: '#5ee9b5' }),
  );
  for (const description of ['Pix enviado Fulano Teste', 'Pagamento Mercado Exemplo']) {
    const neutral = description.startsWith('Pix');
    for (let day = 1; day <= 2; day++)
      await run(() =>
        ledger.create(
          {
            accountId: a.id,
            transactionType: neutral ? 'transfer' : 'expense',
            amount: -100,
            transactionDate: '2026-01-0' + day,
            description,
            categoryId: neutral ? null : category.id,
            categoryChoiceExplicit: true,
            sourceKind: 'account_statement',
          },
          true,
        ),
      );
  }
  const items = ['Pix enviado Fulano Teste', 'Pagamento Mercado Exemplo'].map((description, i) => ({
    description,
    sourceRow: i + 1,
    sourcePage: 1,
    amount: -200,
    transactionDate: '2026-01-04',
    sourceOperationId: 'learn' + i,
    balanceAfter: 9400 - i * 200,
  }));
  const draft = await run(() =>
    imports.upload(a.id, Buffer.from('learn-check'), 'learn.csv', {
      openingBalance: 9600,
      closingBalance: 9200,
      items,
    }),
  );
  expect(draft.items[0].transactionType).toBe('unclassified');
  expect(draft.items[1].categoryId).toBe(category.id);
  expect(draft.items[1].categoryOrigin).toBe('history');
  const select = { selected: true, transactionType: 'expense' as const };
  const revised = await run(() =>
    imports.review(
      draft.id,
      draft.items[1].id,
      { ...select, selected: false },
      String(draft.version),
    ),
  );
  expect(revised.items[1]).toMatchObject({
    categoryId: category.id,
    categoryOrigin: 'history',
    categoryChoiceExplicit: false,
  });
  const cleared = await run(() =>
    imports.review(
      draft.id,
      draft.items[1].id,
      { ...select, categoryId: null },
      String(revised.version),
    ),
  );
  expect(cleared.items[1]).toMatchObject({ categoryId: null, categoryChoiceExplicit: true });
});

it('identifies Mercado Pago parties and nets canceled sales against income', async () => {
  const run = <T>(fn: () => Promise<T>) => db.forUser(db.user, fn);
  const a = await run(() =>
    accounts.create({
      name: 'Engine test',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 10000,
      openingDate: '2026-01-01',
    }),
  );
  const agent = await run(() => counterparties.create('Empresa Exemplo'));
  const cat = await run(() =>
    categories.save({ name: 'Rendimentos', type: 'income', color: '#5ee9b5' }),
  );
  const sale = 'Liberação de dinheiro Venda com Pix';
  const items = [
    'Pagamento com QR Pix Empresa Exemplo',
    'Rendimentos',
    sale,
    'Cancelamento de ' + sale,
  ].map((description, i) => ({
    description,
    sourceRow: i + 1,
    sourcePage: 1,
    sourceOperationId: 'engine' + i,
    transactionDate: '2026-01-0' + (i + 2),
    amount: [-500, 30, 200, -200][i],
    balanceAfter: [9500, 9530, 9730, 9530][i],
  }));
  const draft = await run(() =>
    imports.upload(a.id, Buffer.from('mp engine'), 'mp.csv', {
      openingBalance: 10000,
      closingBalance: 9530,
      items,
    }),
  );
  expect(draft.items[0].counterpartyId).toBe(agent.id);
  expect(draft.items[1].categoryId).toBe(cat.id);
  expect(draft.items[1].categoryOrigin).toBe('bank');
  expect(draft.items[3].refundItemId).toBe(draft.items[2].id);
  await run(() => imports.confirm(draft.id, draft.version, 'engine-confirm'));
  expect(
    (await run(() => ledger.exportRecords())).find((r) => r.accountId === a.id && r.amount === 30)
      ?.categoryOrigin,
  ).toBe('bank');
  const records = (await run(() => ledger.exportRecords())).filter((r) => r.accountId === a.id);
  expect(records.find((r) => r.amount === -200)).toMatchObject({
    transactionType: 'income',
    refundOfId: records.find((r) => r.amount === 200)?.id,
  });
});

it('replaces a closed month from a new draft, preserving explicit classifications and preventing stale or partial corrections', async () => {
  const run = <T>(fn: () => Promise<T>) => db.forUser(db.user, fn);
  const a = await run(() =>
    accounts.create({
      name: 'Month truth',
      institution: 'mercado_pago',
      type: 'checking',
      openingBalance: 10000,
      openingDate: '2025-01-01',
    }),
  );
  const cat = await run(() =>
    categories.save({ name: 'Month actual', type: 'expense', color: '#5ee9b5' }),
  );
  const statement = (key: string, amount: number, extra: boolean) => {
    const items = [
      {
        sourcePage: 1,
        sourceRow: 1,
        transactionDate: extra ? '2025-01-02' : '2025-01-01',
        description: 'Pagamento loja ' + key,
        amount,
        balanceAfter: 10000 + amount,
        sourceOperationId: 'bank-op-1',
      },
    ];
    if (extra)
      items.push({
        ...items[0],
        sourceRow: 2,
        transactionDate: '2025-01-31',
        amount: 1500,
        balanceAfter: 11500 + amount,
        description: 'Pix recebido Exemplo',
        sourceOperationId: 'bank-op-2',
      });
    return run(() =>
      imports.upload(a.id, Buffer.from(key), key + '.csv', {
        openingBalance: 10000,
        closingBalance: items.at(-1)!.balanceAfter,
        items,
      }),
    );
  };
  const first = await statement('first', -500, false);
  const reviewed = await run(() =>
    imports.review(
      first.id,
      first.items[0].id,
      { selected: true, transactionType: 'expense', categoryId: cat.id },
      String(first.version),
    ),
  );
  const check = await run(() => imports.monthClosure(first.id, '2025-01'));
  expect(check.missing).toHaveLength(1);
  const other = await run(() =>
    ledger.create({
      accountId: a.id,
      description: 'Manual not in bank',
      transactionDate: '2025-01-12',
      amount: -100,
      transactionType: 'expense',
    }),
  );
  await expect(run(() => imports.monthClosure(first.id, '2025-01', check.token))).rejects.toThrow(
    /prévia/,
  );
  const preview = await run(() => imports.monthClosure(reviewed.id, '2025-01'));
  expect(preview.annul).toHaveLength(1);
  const applyPartial = (coverageEnd?: string) =>
    run(() =>
      imports.monthClosure(first.id, '2025-01', preview.token, {
        fullMonthConfirmed: true,
        coverageStart: '2025-01-01',
        coverageEnd,
      }),
    );
  await expect(applyPartial()).rejects.toThrow(/incompleto/);
  await expect(applyPartial('2025-01-30')).rejects.toThrow(/incompleto/);
  await expect(run(() => imports.monthClosure(first.id, '2025-01', preview.token))).rejects.toThrow(
    /Confirme/,
  );
  expect((await run(() => ledger.find(other.id))).amount).toBe(-100);
  await run(() =>
    imports.monthClosure(first.id, '2025-01', preview.token, {
      fullMonthConfirmed: true,
      coverageStart: '2025-01-01',
      coverageEnd: '2025-01-31',
    }),
  );
  expect((await run(() => imports.preview(first.id))).annulled).toHaveLength(1);
  const before = (await run(() => ledger.exportRecords())).filter((r) => r.accountId === a.id);
  expect(before).toHaveLength(1);
  expect(before[0].id).not.toBe(other.id);
  const second = await statement('replacement', -800, true);
  const replacement = await run(() => imports.monthClosure(second.id, '2025-01'));
  expect(replacement).toMatchObject({
    replacesPrevious: true,
    netMovement: 700,
    annul: [],
    blocked: [],
    corrections: [{ amount: -800, previous: { amount: -500 } }],
  });
  await run(() =>
    imports.monthClosure(second.id, '2025-01', replacement.token, {
      fullMonthConfirmed: true,
      coverageStart: '2025-01-01',
      coverageEnd: '2025-01-31',
    }),
  );
  const after = (await run(() => ledger.exportRecords())).filter((r) => r.accountId === a.id);
  expect(after).toHaveLength(2);
  expect(after.find((r) => r.id === before[0].id)).toMatchObject({
    categoryId: cat.id,
    amount: -800,
    transactionDate: '2025-01-02',
    description: 'Pagamento loja replacement',
    statementLocked: true,
  });
  expect((await run(() => accounts.find(a.id))).balance).toBe(10700);
  expect(await run(() => imports.monthClosure(second.id, '2025-01'))).toMatchObject({
    kept: 2,
    missing: [],
    annul: [],
    corrections: [],
  });
});
