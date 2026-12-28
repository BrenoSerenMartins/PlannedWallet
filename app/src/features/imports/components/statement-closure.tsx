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
    [start, setStart] = useState(''),
    [end, setEnd] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const month = batch.items[0]?.transactionDate.slice(0, 7);
  if (
    (batch.reportType !== 'account_statement' && batch.reportType !== 'benefit_statement') ||
    (batch.status === 'draft' &&
      (batch.reportType !== 'account_statement' ||
        batch.openingBalance == null ||
        batch.closingBalance == null)) ||
    !month ||
    month >= dateToday().slice(0, 7) ||
    batch.items.some((i) => !i.transactionDate.startsWith(month))
  )
    return null;
  const label = month.split('-').reverse().join('/');
  const closed = !!batch.closedMonth;
  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const requirePeriod = !!preview?.annul.length;
  const validPeriod = !requirePeriod || (start === month + '-01' && end === lastDay);
  async function run(apply: boolean) {
    setBusy(true);
    setError('');
    try {
      if (closed) await write('/imports/' + batch.id + '/month-reopen', { version: batch.version });
      else {
        const data = await write<Preview>('/imports/' + batch.id + '/month-closure', {
          month,
          fullMonthConfirmed: apply && confirmed,
          coverageStart: apply && requirePeriod ? start : undefined,
          coverageEnd: apply && requirePeriod ? end : undefined,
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
          setStart('');
          setEnd('');
          setConfirmed(false);
          setError('');
          setPreview(undefined);
          if (!closed) void run(false);
        }}
      >
        {closed
          ? 'Mês fechado'
          : batch.status === 'draft'
            ? 'Conferir extrato mensal'
            : 'Fechar mês'}{' '}
        · {label}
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
                {preview.replacesPrevious
                  ? 'Substituir fechamento anterior'
                  : 'Conferência do extrato'}
              </strong>
              {batch.openingBalance != null && batch.closingBalance != null ? (
                <dl className="statement-totals">
                  <div>
                    <dt>Saldo inicial</dt>
                    <dd>{money(batch.openingBalance)}</dd>
                  </div>
                  <div>
                    <dt>Movimentação líquida</dt>
                    <dd>
                      {money(preview.netMovement ?? batch.closingBalance - batch.openingBalance)}
                    </dd>
                  </div>
                  <div>
                    <dt>Saldo final do extrato</dt>
                    <dd>{money(batch.closingBalance)}</dd>
                  </div>
                </dl>
              ) : (
                <p>Sem saldos para conferência. Confira todos os movimentos antes de fechar.</p>
              )}
              <strong>
                {preview.kept} mantidos · {preview.neutral} corrigidos para neutro ·{' '}
                {preview.refunds} reembolsos vinculados
              </strong>
              {!!preview.corrections?.length && (
                <section className="statement-differences">
                  <strong>Corrigir pelo extrato ({preview.corrections.length})</strong>
                  <ul>
                    {preview.corrections.map((r, i) => (
                      <li key={i}>
                        <span>
                          {shortDate(r.previous.date)} · {r.previous.description} ·{' '}
                          {money(r.previous.amount)} → {shortDate(r.date)} · {r.description}
                        </span>
                        <strong>{money(r.amount)}</strong>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <Differences title="Vínculos a resolver antes de fechar" rows={preview.blocked} />
              <Differences title="Adicionar do extrato" rows={preview.missing} />
              <Differences title="Anular por ausência no extrato" rows={preview.annul} />
              {!preview.blocked.length && (
                <>
                  <p>
                    Todas as linhas do arquivo entram, inclusive as desmarcadas. O fechamento
                    protege valor, data e descrição. Categorias e vínculos continuam editáveis.
                  </p>
                  {requirePeriod && (
                    <section className="statement-period">
                      <strong>Confira o período antes de anular</strong>
                      <p>
                        Informe as datas do período exportado no banco, mesmo nos dias sem
                        movimentação.
                      </p>
                      <div>
                        <label>
                          Início do extrato
                          <input
                            type="date"
                            value={start}
                            onChange={(e) => {
                              setStart(e.target.value);
                              setConfirmed(false);
                            }}
                          />
                        </label>
                        <label>
                          Fim do extrato
                          <input
                            type="date"
                            value={end}
                            onChange={(e) => {
                              setEnd(e.target.value);
                              setConfirmed(false);
                            }}
                          />
                        </label>
                      </div>
                      {start && end && !validPeriod && (
                        <p role="alert" className="form-error">
                          Esse período não cobre exatamente {label}. Use a importação comum para
                          manter os demais lançamentos.
                        </p>
                      )}
                    </section>
                  )}
                  <CheckboxField checked={confirmed} onChange={setConfirmed}>
                    Conferi que o arquivo cobre todo o mês de {label}, inclusive dias sem
                    movimentos.
                  </CheckboxField>
                  <Button
                    disabled={!validPeriod || !confirmed || busy}
                    onClick={() => void run(true)}
                  >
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
