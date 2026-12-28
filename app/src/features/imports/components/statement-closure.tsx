import { useState } from 'react';
import type { components } from '../../../shared/api/generated';
import type { ImportBatch } from '../../../shared/api/resources';
import { useFinanceWrite } from '../../../shared/api/use-finance-write';
import { dateToday, money, shortDate } from '../../../shared/formatting/money';
import { CheckboxField } from '../../../shared/ui/controls/checkbox-field';
import { Button, Modal } from '../../../shared/ui/primitives';
import './statement-closure.css';

type Preview = components['schemas']['StatementClosureDto'];
function Differences({ title, rows }: { title: string; rows: Preview['annul'] }) {
  if (!rows.length) return null;
  return (
    <section className="statement-differences">
      <strong>
        {title} ({rows.length})
      </strong>
      <ul>
        {rows.map((r, i) => (
          <li key={i}>
            <span>
              {shortDate(r.date)} · {r.description}
            </span>
            <strong>{money(r.amount)}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function StatementClosure({
  batch,
  refresh,
}: {
  batch: ImportBatch;
  refresh: () => Promise<unknown>;
}) {
  const write = useFinanceWrite();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const month = batch.items[0]?.transactionDate.slice(0, 7);
  if (
    !month ||
    month >= dateToday().slice(0, 7) ||
    batch.items.some((i) => !i.transactionDate.startsWith(month))
  )
    return null;
  const label = month.split('-').reverse().join('/');
  const closed = !!batch.closedMonth;
  async function run(apply: boolean) {
    setBusy(true);
    setError('');
    try {
      if (closed) await write('/imports/' + batch.id + '/month-reopen', { version: batch.version });
      else {
        const data = await write<Preview>('/imports/' + batch.id + '/month-closure', {
          month,
          token: apply ? preview?.token : undefined,
        });
        if (!apply) {
          setPreview(data);
          return;
        }
      }
      setOpen(false);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível atualizar o mês.');
      setConfirmed(false);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="statement-closure">
      <Button
        className="secondary"
        onClick={() => {
          setOpen(true);
          setConfirmed(false);
          setError('');
          setPreview(undefined);
          if (!closed) void run(false);
        }}
      >
        {closed ? 'Mês fechado' : 'Fechar mês'} · {label}
      </Button>
      <Modal
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v);
        }}
        title={(closed ? 'Mês fechado · ' : 'Conferir mês · ') + label}
      >
        <div className="form-stack">
          {!closed && <Differences title="Anulado pelo extrato" rows={batch.annulled ?? []} />}
          {closed ? (
            <>
              <p>
                Valor, data e descrição protegidos. Reabrir libera a edição e mantém as anulações.
              </p>
              <Differences title="Anulado pelo extrato" rows={batch.annulled ?? []} />
              <Button className="secondary" disabled={busy} onClick={() => void run(true)}>
                Reabrir mês
              </Button>
            </>
          ) : preview ? (
            <>
              <strong>
                {preview.kept} mantidos · {preview.neutral} corrigidos para neutro ·{' '}
                {preview.refunds} reembolsos vinculados
              </strong>
              <Differences title="Vínculos a resolver antes de fechar" rows={preview.blocked} />
              <Differences title="Adicionar do extrato" rows={preview.missing} />
              <Differences title="Anular por ausência no extrato" rows={preview.annul} />
              {!preview.blocked.length && (
                <>
                  <p>
                    O extrato substitui o mês nesta conta. Só categorias e vínculos continuam
                    editáveis.
                  </p>
                  <CheckboxField checked={confirmed} onChange={setConfirmed}>
                    Conferi que o arquivo cobre todo o mês de {label}, inclusive dias sem
                    movimentos.
                  </CheckboxField>
                  <Button disabled={!confirmed || busy} onClick={() => void run(true)}>
                    {preview.annul.length
                      ? 'Anular indicados e fechar mês'
                      : 'Confirmar fechamento'}
                  </Button>
                </>
              )}
            </>
          ) : busy ? (
            <span>Conferindo movimentos…</span>
          ) : null}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}
