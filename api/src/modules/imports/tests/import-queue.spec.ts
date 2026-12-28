import { ConflictException } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import { ImportQueueService } from '../services/import-queue.service.js';
import { estimatedInstallmentYearWarning } from '../../../core/financial-files/invoice-values.js';

function setupQueue() {
  const job = { id: 'job-id', file_name: 'invoice.pdf', payload: {}, lease: 'lease' };
  const saved = vi.fn();
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes('RETURNING id,file_name'))
      return query.mock.calls.filter(([query]) => query === sql).length === 1 ? [job] : [];
    if (sql.includes('FROM wallet.card_invoice_imports')) return [];
    if (sql.includes('FROM wallet.financial_accounts')) return [{ ...job, id: 'account-id' }];
    if (sql.includes('reason=$8') || sql.includes("SET status='failed'")) saved(values);
    return [];
  });
  const db = {
    forUser: (_: string, action: () => Promise<unknown>) => action(),
    workspaceId: 'workspace-id',
    query,
  };
  const invoices = {
    destinations: vi.fn().mockResolvedValue([{ id: 'card-id' }]),
    paymentTargets: vi
      .fn()
      .mockResolvedValue([{ cardId: 'card-id', month: '2026-12', remaining: 35000 }]),
    import: vi.fn().mockResolvedValue({
      id: 'invoice-id',
      billMonth: '2026-12',
      status: 'review',
      version: 1,
      parsed: { warnings: [] },
      reconciliation: [],
    }),
    confirm: vi.fn(),
  };
  const imports = {
    sourceAccount: vi.fn().mockResolvedValue({ id: 'account-id', institution: 'mercado_pago' }),
    extract: vi.fn().mockResolvedValue({}),
    upload: vi.fn(),
    review: vi.fn(),
    confirm: vi.fn(),
    detect: vi.fn().mockResolvedValue({
      kind: 'card_invoice',
      institution: 'inter',
      automaticMonth: '2026-12',
    }),
  };
  const crypto = {
    decrypt: vi.fn().mockResolvedValue({ automatic: true, bytes: 'cGRm' }),
    encrypt: vi.fn().mockResolvedValue({ ciphertext: true }),
  };
  const queue = new ImportQueueService(
    db as never,
    crypto as never,
    invoices as never,
    imports as never,
  );
  return {
    queue,
    query,
    drain: () => queue['drain']('actor-id', 'workspace-id'),
    saved,
    invoices,
    imports,
    crypto,
  };
}

it('preserves a review when automatic invoice confirmation needs reconciliation', async () => {
  const { drain, invoices, saved } = setupQueue();
  const reason = 'O total a pagar inclui ajustes que ainda precisam ser conciliados.';
  invoices.confirm.mockRejectedValue(new ConflictException(reason));
  await drain();
  expect(invoices.confirm).toHaveBeenCalledWith('invoice-id', '1');
  expect(saved).toHaveBeenCalledExactlyOnceWith([
    'job-id',
    'review',
    { ciphertext: true },
    '/cards?card=card-id&month=2026-12',
    'lease',
    null,
    'invoice-id',
    reason,
  ]);
});

it('requeues a retained source with the supplied password and its original automatic mode', async () => {
  const { queue, query, crypto } = setupQueue();
  vi.spyOn(queue as unknown as { wake: () => void }, 'wake').mockImplementation(() => {});
  query.mockResolvedValueOnce([
    { id: 'job-id', file_name: 'invoice.pdf', payload: { ciphertext: 'original' }, lease: 'lease' },
  ]);
  await expect(queue.retry('actor-id', 'job-id', { password: 'example' })).resolves.toEqual({
    id: 'job-id',
  });
  expect(crypto.encrypt).toHaveBeenCalledWith('workspace-id', 'import-job', 'job-id', {
    automatic: true,
    bytes: 'cGRm',
    password: 'example',
    cpf: undefined,
  });
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining("status='queued'"), [
    'job-id',
    { ciphertext: true },
  ]);
});

it.each([
  estimatedInstallmentYearWarning,
  'O ano de compras parceladas sem data completa foi estimado. Confira antes de confirmar.',
])('confirms automatically with an estimated installment year (%s)', async (warning) => {
  const { drain, invoices, saved } = setupQueue();
  const draft = await invoices.import();
  draft.parsed.warnings = [warning];
  await drain();
  expect(invoices.confirm).toHaveBeenCalledWith('invoice-id', '1');
  expect(saved.mock.calls[0][0][1]).toBe('completed');
});

it('keeps a reconciliation warning alongside an estimated year', async () => {
  const { drain, invoices, saved } = setupQueue();
  const draft = await invoices.import();
  const reason = 'As compras identificadas não somam o total da fatura.';
  draft.parsed.warnings = [estimatedInstallmentYearWarning, reason];
  await drain();
  expect(invoices.confirm).not.toHaveBeenCalled();
  expect(saved.mock.calls[0][0]).toEqual(expect.arrayContaining(['review', reason]));
});

it.each([
  ['mercado_pago', 'running_balance', 'source-id', true],
  ['mercado_pago', 'running_balance', null, false],
  ['mercado_pago', 'partial', 'source-id', false],
  ['c6', 'running_balance', 'source-id', false],
])(
  'uses the statement balance reference when available (%s, %s, %s)',
  async (institution, reconciliationCapability, sourceOperationId, canConfirm) => {
    const { drain, imports, saved } = setupQueue();
    imports.detect.mockResolvedValue({ kind: 'account_statement', institution });
    imports.sourceAccount.mockResolvedValue({ id: 'account-id', institution });
    imports.upload.mockResolvedValue({
      id: 'statement-id',
      status: 'draft',
      version: 1,
      openingMismatch: true,
      willInitializeOpening: false,
      reconciliationCapability,
      items: [
        {
          action: 'create',
          selected: true,
          transactionType: 'income',
          description: 'Pix recebido',
          sourceOperationId,
        },
      ],
    });
    await drain();
    if (canConfirm) {
      expect(imports.confirm).toHaveBeenCalledWith('statement-id', 1, 'queue:job-id');
      expect(saved.mock.calls[0][0][1]).toBe('completed');
    } else {
      expect(imports.confirm).not.toHaveBeenCalled();
      expect(saved.mock.calls[0][0]).toEqual(
        expect.arrayContaining(['review', expect.stringContaining('saldo inicial do extrato')]),
      );
    }
  },
);

it('stores a safe diagnostic for unexpected failures without exposing error details', async () => {
  const { drain, crypto, saved } = setupQueue();
  crypto.decrypt.mockRejectedValue(new Error('private file details'));
  await drain();
  expect(saved).toHaveBeenCalledExactlyOnceWith([
    'job-id',
    expect.stringContaining('abrir o arquivo salvo'),
    'lease',
  ]);
  expect(JSON.stringify(saved.mock.calls)).not.toContain('private file details');
});

it.each([false, true])(
  'automates safe statement rows and reports ambiguity (%s)',
  async (ambiguous) => {
    const { drain, imports, saved } = setupQueue();
    imports.detect.mockResolvedValue({ kind: 'account_statement', institution: 'mercado_pago' });
    imports.upload.mockResolvedValue({
      id: 'statement-id',
      status: 'draft',
      version: 1,
      items: [
        { action: 'recorded', duplicateLocked: true, duplicateCandidate: true },
        {
          action: 'reconcile',
          linkedTransactionId: 'exact-match',
          selected: true,
          description: 'Pix',
        },
        ambiguous
          ? { action: 'review', duplicateCandidate: true, selected: false }
          : {
              action: 'create',
              selected: true,
              transactionType: 'transfer',
              description: 'Dinheiro reservado Pagamento de fatura',
              amount: -500,
              pocketMovement: true,
              pocketId: null,
            },
      ],
    });
    await drain();
    if (ambiguous) {
      expect(imports.confirm).not.toHaveBeenCalled();
      expect(saved.mock.calls[0][0]).toEqual(
        expect.arrayContaining(['review', expect.stringContaining('possíveis duplicidades')]),
      );
    } else {
      expect(imports.confirm).toHaveBeenCalledWith('statement-id', 1, 'queue:job-id');
      expect(saved.mock.calls[0][0][1]).toBe('completed');
    }
  },
);

it('sends a same-day cofrinho movement to review even in automatic mode', async () => {
  const { drain, imports, saved } = setupQueue();
  imports.detect.mockResolvedValue({ kind: 'account_statement', institution: 'mercado_pago' });
  imports.upload.mockResolvedValue({
    id: 'statement-id',
    status: 'draft',
    version: 1,
    items: [
      {
        action: 'create',
        selected: true,
        transactionType: 'transfer',
        description: 'Dinheiro reservado Emergências',
        pocketId: 'pocket-id',
        pocketMovement: true,
        pocketReferenceKey: 'reference-id',
      },
    ],
  });

  await drain();

  expect(imports.confirm).not.toHaveBeenCalled();
  expect(saved.mock.calls[0][0]).toEqual(
    expect.arrayContaining(['review', expect.stringContaining('saldo de referência do cofrinho')]),
  );
});

it.each([false, true])(
  'links a recognized payee only to an exact unpaid bill (%s)',
  async (exact) => {
    const { drain, query, imports, invoices, saved } = setupQueue();
    imports.detect.mockResolvedValue({ kind: 'account_statement', institution: 'mercado_pago' });
    const item = {
      id: 'item-id',
      action: 'create',
      selected: true,
      transactionType: 'expense',
      amount: -35000,
      description: 'Pix enviado',
      transactionDate: '2026-12-15',
      counterpartyId: 'payee-id',
    };
    const draft = { id: 'statement-id', status: 'draft', version: 1, items: [item] };
    imports.upload.mockResolvedValue(draft);
    imports.review.mockResolvedValue({ ...draft, version: 2 });
    const lookup = query.getMockImplementation()!;
    query.mockImplementation(async (sql, values) => {
      if (sql.includes('FROM wallet.counterparties'))
        return [
          {
            id: 'payee-id',
            name: 'Recebedor do cartão',
            payment_card_id: 'card-id',
            file_name: '',
            payload: {},
            lease: '',
          },
        ];
      return lookup(sql, values);
    });
    if (!exact) invoices.paymentTargets.mockResolvedValue([]);
    await drain();
    if (exact) {
      expect(imports.review).toHaveBeenCalledWith(
        'statement-id',
        'item-id',
        expect.objectContaining({
          cardId: 'card-id',
          cardBillMonth: '2026-12',
          counterpartyId: 'payee-id',
        }),
        '1',
      );
      expect(imports.confirm).toHaveBeenCalledWith('statement-id', 2, 'queue:job-id');
    } else {
      expect(imports.review).not.toHaveBeenCalled();
      expect(imports.confirm).not.toHaveBeenCalled();
      expect(saved.mock.calls[0][0]).toEqual(
        expect.arrayContaining(['review', expect.stringContaining('pagamentos de cartão')]),
      );
    }
  },
);
