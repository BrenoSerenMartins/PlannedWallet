import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { jsonBody, request } from '../../../shared/api/client';
import type { MonthlyPlan } from '../../../shared/api/resources';
import { money, parseMoney } from '../../../shared/formatting/money';
import { Button, Modal } from '../../../shared/ui/primitives';

const labels = {
  manual: 'Manual',
  calculated: 'Calculado',
  estimated: 'Receitas menos despesas do mês anterior',
  unavailable: 'Sem referência',
};

export function PlanningOpening({
  month,
  opening,
  totals,
  projectedResult,
}: {
  month: string;
  opening: NonNullable<MonthlyPlan['opening']>;
  totals: MonthlyPlan['totals'];
  projectedResult: number | null;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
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

  const otherMovements =
    opening.amount === null || opening.available === null
      ? null
      : opening.available - opening.amount - totals.actualResult;
  return (
    <>
      <button
        type="button"
        className="planning-balance-link"
        onClick={() => {
          setEditing(false);
          setError('');
          setOpen(true);
        }}
      >
        Conferir saldos <ChevronRight size={14} aria-hidden="true" />
      </button>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        title="Conferir saldos"
      >
        <dl className="planning-opening-details">
          <div>
            <dt>
              Saldo do mês anterior <small>{labels[opening.source]}</small>
            </dt>
            <dd>{opening.amount === null ? 'Indisponível' : money(opening.amount)}</dd>
          </div>
          <div>
            <dt>Resultado realizado no mês</dt>
            <dd>{money(totals.actualResult)}</dd>
          </div>
          {!!totals.carryoverAdjustment && (
            <div>
              <dt>
                Ajuste de saldo trazido <small>Incluído no resultado deste mês</small>
              </dt>
              <dd>{money(totals.carryoverAdjustment)}</dd>
            </div>
          )}
          {otherMovements !== null && otherMovements !== 0 && (
            <div>
              <dt>
                Outros movimentos <small>Diferença entre o resultado e os fluxos das contas</small>
              </dt>
              <dd>{money(otherMovements)}</dd>
            </div>
          )}
          <div>
            <dt>Disponível pelos fluxos registrados</dt>
            <dd>{opening.available === null ? 'Indisponível' : money(opening.available)}</dd>
          </div>
          {projectedResult !== null && (
            <div>
              <dt>
                Resultado esperado <small>Somado ao saldo trazido para estimar o fechamento</small>
              </dt>
              <dd>{money(projectedResult)}</dd>
            </div>
          )}
        </dl>
        {editing ? (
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
        ) : (
          <Button
            className="secondary"
            onClick={() => {
              setValue(opening.amount === null ? '' : money(opening.amount));
              setEditing(true);
            }}
          >
            Editar saldo trazido
          </Button>
        )}
      </Modal>
    </>
  );
}
