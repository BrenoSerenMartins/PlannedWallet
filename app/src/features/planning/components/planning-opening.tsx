import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { jsonBody, request } from '../../../shared/api/client';
import type { MonthlyPlan } from '../../../shared/api/resources';
import { money, parseMoney } from '../../../shared/formatting/money';
import { Button, Modal } from '../../../shared/ui/primitives';

const labels = {
  manual: 'Manual',
  calculated: 'Calculado',
  estimated: 'Estimado pelo mês anterior',
  unavailable: 'Sem referência',
};

export function PlanningOpening({
  month,
  opening,
}: {
  month: string;
  opening: NonNullable<MonthlyPlan['opening']>;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(reset = false) {
    setBusy(true);
    setError('');
    try {
      await request(`/planning/${month}/opening`, {
        method: 'PUT',
        body: jsonBody({ amount: reset ? null : parseMoney(value) }),
      });
      await client.invalidateQueries();
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar o saldo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="planning-opening">
      <div>
        <span>Saldo trazido · {labels[opening.source]}</span>
        <strong>{opening.amount === null ? 'Indisponível' : money(opening.amount)}</strong>
      </div>
      <div>
        <span>Disponível no planejamento</span>
        <strong>{opening.available === null ? 'Indisponível' : money(opening.available)}</strong>
      </div>
      <Button
        className="secondary compact"
        onClick={() => {
          setValue(opening.amount === null ? '' : money(opening.amount));
          setError('');
          setOpen(true);
        }}
      >
        Editar saldo trazido
      </Button>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        title="Saldo trazido"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            Disponível na virada (R$)
            <input
              inputMode="decimal"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              disabled={busy}
              required
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="inline-actions">
            <Button type="submit" disabled={busy || !value.trim()}>
              Salvar saldo
            </Button>
            {opening.source === 'manual' && (
              <Button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void save(true)}
              >
                Voltar ao automático
              </Button>
            )}
          </div>
        </form>
      </Modal>
    </div>
  );
}
