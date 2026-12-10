import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Account, BalanceHistory } from '../../../shared/api/resources';
import { request } from '../../../shared/api/client';
import { money } from '../../../shared/formatting/money';
import { EmptyState, Button, ErrorState } from '../../../shared/ui/primitives';
const labels: Record<string, string> = {
  manual: 'Conferência manual',
  statement: 'Base identificada no extrato',
  rebase: 'Histórico recalculado',
  undo: 'Correção desfeita',
  legacy_conversion: 'Correções antigas preservadas',
};
export function balanceHistoryQuery(accountId: string) {
  return {
    queryKey: ['balance-history', accountId],
    queryFn: () => request<BalanceHistory[]>(`/accounts/${accountId}/balance-history`),
    staleTime: 30_000,
  };
}
export function BalanceHistoryPanel({
  account,
  onChanged,
}: {
  account: Account;
  onChanged: () => void;
}) {
  const history = useQuery(balanceHistoryQuery(account.id));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function undo(id: string) {
    if (
      !window.confirm(
        'Desfazer esta correção e restaurar a referência anterior? Seus movimentos financeiros serão preservados.',
      )
    )
      return;
    setBusy(true);
    setError('');
    try {
      await request(`/accounts/${account.id}/balance-adjustments/${id}/reversals`, {
        method: 'POST',
        headers: { 'If-Match': String(account.version) },
      });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível desfazer.');
    } finally {
      setBusy(false);
    }
  }
  if (!history.data && history.isError)
    return <ErrorState error={history.error} retry={() => void history.refetch()} />;
  if (!history.data)
    return (
      <p className="field-help" role="status">
        Buscando histórico…
      </p>
    );
  return (
    <div className="form-stack balance-history">
      <p>
        As correções ajustam o saldo base. Elas ficam neste histórico, separadas de receitas,
        despesas e transferências.
      </p>
      {!history.data.length && <EmptyState title="Nenhuma alteração no saldo base" compact />}
      {history.data.map((event) => (
        <article className="panel" key={event.id}>
          <strong>{labels[event.operation] ?? event.operation}</strong>
          <p>{event.reason}</p>
          <small>{new Date(event.createdAt).toLocaleString('pt-BR')}</small>
          {event.newBasis.referenceBalance !== undefined && (
            <p>
              Referência: {money(event.newBasis.referenceBalance)}
              {event.newBasis.referenceDate
                ? ` · ${new Date(event.newBasis.referenceDate + 'T12:00:00').toLocaleDateString('pt-BR')}`
                : ''}
            </p>
          )}
          <details>
            <summary>Detalhes do cálculo</summary>
            <p>
              Base anterior: {money(event.previousBase)} · nova base: {money(event.newBase)}
            </p>
          </details>
          {typeof event.details.targetBalance === 'number' && (
            <p>Saldo conferido: {money(event.details.targetBalance)}</p>
          )}
          {event.operation === 'manual' && account.balanceBasis?.originId === event.id && (
            <Button className="secondary" disabled={busy} onClick={() => void undo(event.id)}>
              Desfazer correção
            </Button>
          )}
          {event.operation === 'legacy_conversion' &&
            Array.isArray(event.details.legacyCorrections) && (
              <details>
                <summary>Ver correções anteriores</summary>
                {event.details.legacyCorrections.map((row: any) => (
                  <p key={row.id}>
                    {row.date} · {money(Number(row.amount))} · {row.adjustment?.reason}
                  </p>
                ))}
              </details>
            )}
        </article>
      ))}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
