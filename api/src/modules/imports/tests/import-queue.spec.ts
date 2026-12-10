import { ConflictException } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import { ImportQueueService } from '../services/import-queue.service.js';

function setupQueue() {
  const job = { id: 'job-id', file_name: 'invoice.pdf', payload: {}, lease: 'lease' };
  const saved = vi.fn();
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes('RETURNING id,file_name'))
      return query.mock.calls.filter(([query]) => query === sql).length === 1 ? [job] : [];
    if (sql.includes('FROM wallet.card_invoice_imports')) return [];
    if (sql.includes('reason=$8') || sql.includes("SET status='failed'")) saved(values);
    return [];
  });
  const db = { forUser: (_: string, action: () => Promise<unknown>) => action(), query };
  const invoices = {
    destinations: vi.fn().mockResolvedValue([{ id: 'card-id' }]),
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
  return { drain: () => queue['drain']('actor-id', 'workspace-id'), saved, invoices, crypto };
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
