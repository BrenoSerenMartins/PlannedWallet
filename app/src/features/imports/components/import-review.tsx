import { StatementClosure } from './statement-closure';
import { HelpTip, Tooltip } from '../../../shared/ui/tooltip';
import { ImportBulkReview } from './import-bulk-review';
import { money } from '../../../shared/formatting/money';
import { ImportBalanceSetup } from './import-balance-setup';
import { SettlementReview } from './settlement-review';
import { ReprocessImport } from './reprocess-import';
import { ImportSourceSummary } from './import-source-summary';
import { ViewSwitcher } from '../../../shared/ui/view-switcher';
import { ImportReviewRow } from './import-review-row';
import { useState } from 'react';
import { useImportReview } from '../hooks/use-import-review';
import { CheckCircle2, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ImportBatch } from '../../../shared/api/resources';
import { Button } from '../../../shared/ui/primitives';
export function ImportReview({
  batch,
  refresh,
}: {
  batch: ImportBatch;
  refresh: () => Promise<unknown>;
}) {
  const {
    categories,
    receipt,
    bulkReview,
    page,
    setPage,
    busy,
    error,
    status,
    awaitingConfirmationRefresh,
    selected,
    unresolved,
    review,
    confirm,
    classify,
    reverse,
    retainHistory,
    reopenHistory,
  } = useImportReview(batch, refresh);
  const canIntegrate = batch.canIntegrate !== false;
  const [search, setSearch] = useState('');
  const [view, setView] = useState('all');
  const duplicates = batch.items.filter((item) => item.duplicateLocked);
  const pending = batch.items.filter(
    (item) =>
      !item.duplicateLocked &&
      (item.transactionType === 'unclassified' || (item.duplicateCandidate && !item.selected)),
  );
  const ready = batch.items.filter(
    (item) => item.selected && item.transactionType !== 'unclassified' && !item.duplicateLocked,
  );
  const items = batch.items
    .filter(
      (item) =>
        view === 'all' ||
        (view === 'duplicates'
          ? item.duplicateLocked
          : view === 'pending'
            ? pending.includes(item)
            : ready.includes(item)),
    )
    .filter((item) =>
      `${item.description} ${item.transactionDate} ${item.sourceOperationId ?? ''}`
        .toLocaleLowerCase('pt-BR')
        .includes(search.toLocaleLowerCase('pt-BR')),
    );
  if (batch.reportType === 'settlement')
    return <SettlementReview batch={batch} refresh={refresh} />;
  return (
    <>
      <ReprocessImport
        batch={{ ...batch, status }}
        onProcessed={async () => {
          await refresh();
          setPage(0);
          setView('all');
          setSearch('');
        }}
      />
      <ImportSourceSummary batch={batch} />
      {(status === 'confirmed' || status === 'draft') && (
        <StatementClosure key={batch.id} batch={batch} refresh={refresh} />
      )}
      {batch.reportType === 'benefit_statement' && (
        <div className="context-help-line">
          <div>
            <strong>Alelo Alimentação · histórico parcial</strong>
            <span>Saldo total não comprovado pelo PDF.</span>
          </div>
          <HelpTip
            label="Cobertura do extrato Alelo"
            text="O PDF não informa o saldo anterior nem o saldo após cada compra. Os movimentos serão conferidos ao confirmar, mas isso não comprova o saldo total. Revise compras repetidas e use Corrigir saldo para uma diferença conhecida."
          />
        </div>
      )}
      {canIntegrate && duplicates.length > 0 && (
        <div className="review-banner duplicate-banner" role="status">
          <div>
            <strong>
              {duplicates.length}{' '}
              {duplicates.length === 1
                ? 'duplicata excluída automaticamente'
                : 'duplicatas excluídas automaticamente'}
            </strong>
            <p>
              Não entram no saldo e não podem ser selecionadas. A verificação será repetida antes de
              salvar, inclusive entre arquivos do mesmo lote.
            </p>
          </div>
        </div>
      )}
      {status === 'draft' && (
        <details className="secondary-disclosure" open={!canIntegrate || undefined}>
          <summary>Guardar apenas para consulta</summary>
          <div className="review-banner">
            <div>
              <strong>Quer manter este extrato apenas para consulta?</strong>
              <p>
                Guarda os movimentos do arquivo sem mudar saldos, gastos ou planejamento. O arquivo
                original não é armazenado.
              </p>
            </div>
            <Button
              className="secondary"
              disabled={busy || !navigator.onLine}
              onClick={() => void retainHistory()}
            >
              Salvar apenas como histórico
            </Button>
          </div>
        </details>
      )}
      {status === 'history' && (
        <div className="review-banner">
          <div>
            <strong>Histórico para consulta · não afeta seus saldos</strong>
            <p>
              Estes movimentos ficam separados dos lançamentos financeiros. Confira datas e
              descrição na busca abaixo.
            </p>
          </div>
          {canIntegrate && (
            <Button
              className="secondary"
              disabled={busy || !navigator.onLine}
              onClick={() => void reopenHistory()}
            >
              Revisar para integrar às contas
            </Button>
          )}
        </div>
      )}
      {status === 'draft' && canIntegrate ? (
        <div className="review-banner">
          <div>
            <strong>
              {selected.length} {selected.length === 1 ? 'selecionado' : 'selecionados'} ·{' '}
              {unresolved} a classificar
            </strong>
            <p>
              {batch.reportType === 'benefit_statement'
                ? 'Créditos reconhecidos do benefício são receitas; compras são despesas. Confira categorias e possíveis compras repetidas.'
                : 'Entradas e saídas já foram classificadas pelo valor. Reservas reconhecidas são transferências. Confira as categorias e transferências entre suas próprias contas.'}
            </p>
          </div>
          {unresolved > 0 && (
            <Button className="secondary" disabled={busy} onClick={() => void classify()}>
              Classificar entradas e saídas
            </Button>
          )}
        </div>
      ) : status !== 'draft' ? (
        <div className="review-banner">
          <strong>
            {status === 'confirmed'
              ? 'Revisão concluída. Somente movimentos novos foram adicionados.'
              : status === 'history'
                ? 'Extrato salvo apenas para consulta.'
                : 'Importação desfeita.'}
          </strong>
          {status === 'confirmed' && !batch.closedMonth && (
            <Button
              className="secondary"
              disabled={busy || awaitingConfirmationRefresh}
              onClick={() => void reverse()}
            >
              Desfazer importação
            </Button>
          )}
        </div>
      ) : null}
      {receipt && status === 'confirmed' && (
        <section className="import-receipt panel" aria-label="Resultado da confirmação">
          <h2>Importação confirmada</h2>
          <p>
            {receipt.count ?? 0} novos movimentos · {receipt.reconciled ?? 0} vinculados ·{' '}
            {receipt.skippedDuplicates ?? 0} duplicatas ignoradas
          </p>
          {receipt.balanceBefore !== undefined && receipt.balanceAfter !== undefined && (
            <dl>
              <div>
                <dt>Saldo antes</dt>
                <dd>{money(receipt.balanceBefore)}</dd>
              </div>
              <div>
                <dt>Saldo registrado agora</dt>
                <dd>{money(receipt.balanceAfter)}</dd>
              </div>
            </dl>
          )}
          <p className="field-help">
            {receipt.referenceStatus === 'applied'
              ? 'A referência foi atualizada pelo saldo final do extrato Mercado Pago.'
              : receipt.referenceStatus === 'applied_review' ||
                  receipt.referenceStatus === 'conflict'
                ? 'Há movimentos ou referências de saldo que precisam de conferência.'
                : receipt.referenceStatus === 'manual_preserved'
                  ? 'Sua conferência manual foi preservada; o arquivo não comprova um saldo posterior.'
                  : receipt.referenceStatus === 'unavailable'
                    ? 'O arquivo não fornece uma nova referência automática. A conferência manual foi preservada.'
                    : 'A referência atual foi mantida.'}
          </p>
        </section>
      )}
      <ImportBalanceSetup batch={batch} refresh={refresh} />
      {awaitingConfirmationRefresh && (
        <p className="field-help" role="status">
          Confirmação concluída. Atualize o relatório para carregar os detalhes mais recentes.
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {categories.isError && (
        <p className="field-help" role="alert">
          Não foi possível carregar suas categorias. Tente atualizar a página antes de categorizar.
        </p>
      )}
      {canIntegrate && (
        <div className="review-views">
          <ViewSwitcher
            label="Revisar movimentos"
            value={view}
            onChange={(value) => {
              setView(value);
              setPage(0);
            }}
            options={[
              { value: 'all', label: 'Todos', count: batch.items.length },
              { value: 'pending', label: 'Pendências', count: pending.length },
              { value: 'ready', label: 'Prontos', count: ready.length },
              { value: 'duplicates', label: 'Duplicatas', count: duplicates.length },
            ]}
          />
        </div>
      )}
      <label className="import-search">
        Buscar no extrato
        <input
          type="search"
          value={search}
          placeholder="Descrição, data (AAAA-MM-DD) ou referência"
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
      </label>
      {!items.length && (
        <p className="field-help" role="status">
          Nenhum movimento encontrado para esta busca.
        </p>
      )}
      {status === 'draft' && canIntegrate && (
        <ImportBulkReview
          items={items.slice(page * 25, (page + 1) * 25)}
          categories={categories.data ?? []}
          disabled={busy || !navigator.onLine}
          onReview={bulkReview}
        />
      )}
      <div className="panel review-table-wrap">
        <table className="review-table">
          <thead>
            <tr>
              <th>Usar</th>
              <th>Data / descrição</th>
              <th>Tipo financeiro</th>
              <th>Valor</th>
            </tr>
          </thead>
          <tbody>
            {items.slice(page * 25, (page + 1) * 25).map((item) => (
              <ImportReviewRow
                accountId={batch.accountId}
                sourceKind={batch.reportType ?? 'account_statement'}
                key={item.id}
                item={item}
                disabled={busy || status !== 'draft' || !canIntegrate}
                pockets={batch.pockets}
                categories={categories.data ?? []}
                onReview={review}
              />
            ))}
          </tbody>
        </table>
        <div className="review-pagination">
          <span>
            Página {page + 1} de {Math.max(1, Math.ceil(items.length / 25))}
          </span>
          <div>
            <Tooltip text="Página anterior">
              <button
                className="icon-button"
                aria-label="Página anterior"
                disabled={!page}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft size={19} />
              </button>
            </Tooltip>
            <Tooltip text="Próxima página">
              <button
                className="icon-button"
                aria-label="Próxima página"
                disabled={(page + 1) * 25 >= items.length}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight size={19} />
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
      {status === 'draft' && canIntegrate && (
        <div className="review-confirm contextual-actions">
          <p>
            {batch.items.some((item) => !item.selected && !item.duplicateLocked)
              ? 'Movimentos desmarcados não serão adicionados. Confira suas escolhas antes de confirmar.'
              : 'Confira a classificação e as categorias. As duplicatas identificadas não serão adicionadas.'}
          </p>
          <Button
            disabled={
              busy ||
              !!unresolved ||
              selected.some(
                (item) => item.pocketReferenceKey && item.pocketReferenceCovered === undefined,
              ) ||
              (!selected.length && !duplicates.length) ||
              !navigator.onLine
            }
            onClick={() => void confirm()}
          >
            {busy
              ? 'Aguarde…'
              : selected.length
                ? `Confirmar ${selected.length} ${selected.length === 1 ? 'movimento' : 'movimentos'}`
                : 'Concluir sem novos lançamentos'}
            <CheckCircle2 size={18} />
          </Button>
        </div>
      )}
    </>
  );
}
