import { CheckboxField } from '../../shared/ui/controls/checkbox-field';
import { useState, type ReactNode } from 'react';
import { ArrowRight, History } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { components } from '../../shared/api/generated';
import { request } from '../../shared/api/client';
import { useFinanceWrite } from '../../shared/api/use-finance-write';
import { PageHeader } from '../../shared/ui/page-header';
import { EmptyState, Button, Loading, ErrorState, Modal } from '../../shared/ui/primitives';
import { FinanceForm } from '../../shared/ui/finance-forms';
import { HelpTip } from '../../shared/ui/tooltip';
import { CategorySelect } from '../../shared/ui/category-select';
import { Select } from '../../shared/ui/controls/select';
import type { Category, Counterparty } from '../../shared/api/resources';
import { money, shortDate } from '../../shared/formatting/money';
import './recognition.css';

type Queue = components['schemas']['RecognitionQueueDto'];
type Choice = components['schemas']['RecognitionChoiceDto'];
type Preview = components['schemas']['RecognitionPreviewDto'];
type Change = { id: string; transactionId: string; createdAt: string; undoneAt: string | null };

function RecognitionRow({
  item,
  selection,
  categoryEditor,
  counterpartyEditor,
}: {
  item: Choice;
  selection?: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void };
  categoryEditor?: ReactNode;
  counterpartyEditor?: ReactNode;
}) {
  const suggestion = item.cardName
    ? [item.cardName, item.billMonth]
    : [item.counterpartyName, item.categoryName];
  const suggestionType = item.cardName
    ? 'Vincular pagamento'
    : item.counterpartyName && item.categoryName
      ? 'Identificação e categoria'
      : item.categoryName
        ? 'Categoria sugerida'
        : 'Identificação sugerida';

  return (
    <li className="recognition-item">
      {selection && (
        <CheckboxField
          label={`Selecionar ${item.description}, ${money(item.amount)}`}
          checked={selection.checked}
          disabled={selection.disabled}
          onChange={selection.onChange}
        />
      )}
      <div className="recognition-movement">
        <strong>{item.description}</strong>
        <span className="recognition-meta">
          {item.accountName} · {shortDate(item.date)}
        </span>
      </div>
      <strong
        className={`recognition-amount ${item.amount > 0 ? 'positive-text' : item.amount < 0 ? 'negative-text' : ''}`}
      >
        {item.amount > 0 ? '+' : ''}
        {money(item.amount)}
      </strong>
      <div className="recognition-suggestion">
        <ArrowRight size={16} aria-hidden="true" />
        <div>
          <span className="recognition-meta">{suggestionType}</span>
          <strong>{suggestion.filter(Boolean).join(' · ')}</strong>
          {counterpartyEditor}
          {categoryEditor}
        </div>
        {item.explanation && <HelpTip label="Por que esta sugestão?" text={item.explanation} />}
      </div>
    </li>
  );
}

export function RecognitionPage() {
  const query = useQuery({
    queryKey: ['recognition'],
    queryFn: () => request<Queue>('/recognition'),
  });
  const changes = useQuery({
    queryKey: ['recognition-changes'],
    queryFn: () => request<Change[]>('/recognition/changes'),
  });
  const categories = useQuery({
    queryKey: ['recognition-categories'],
    queryFn: () => request<Category[]>('/categories'),
  });
  const counterparties = useQuery({
    queryKey: ['counterparties'],
    queryFn: () => request<Counterparty[]>('/counterparties'),
  });
  const write = useFinanceWrite();
  const [selected, setSelected] = useState<string[]>([]);
  const [categoryOverrides, setCategoryOverrides] = useState<Record<string, string>>({});
  const [counterpartyOverrides, setCounterpartyOverrides] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const items = query.data?.items ?? [];
  const selection = items
    .filter((item) => selected.includes(item.signature))
    .map((item) => item.signature);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível atualizar a revisão.');
    } finally {
      setBusy(false);
    }
  }

  function updateSelection(item: Choice, checked: boolean) {
    const alternatives = new Set(
      items
        .filter((candidate) => candidate.transactionId === item.transactionId)
        .map((candidate) => candidate.signature),
    );
    setSelected((current) =>
      checked
        ? [...current.filter((signature) => !alternatives.has(signature)), item.signature]
        : current.filter((signature) => signature !== item.signature),
    );
  }

  function reject() {
    return run(async () => {
      await write('/recognition/reject', { signatures: selection });
      setSelected([]);
      setCategoryOverrides({});
      setCounterpartyOverrides({});
    });
  }

  let history: ReactNode;
  if (changes.isPending) history = <Loading />;
  else if (changes.isError)
    history = <ErrorState error={changes.error} retry={() => void changes.refetch()} />;
  else if (!changes.data.length) history = <EmptyState title="Nenhuma alteração recente" compact />;
  else
    history = (
      <ul className="recognition-list">
        {changes.data.map((change) => (
          <li className="recognition-history-item" key={change.id}>
            <div>
              <Link to="/transactions">Ver lançamento</Link>
              <time className="recognition-meta" dateTime={change.createdAt}>
                {new Date(change.createdAt).toLocaleDateString('pt-BR')}
              </time>
            </div>
            {change.undoneAt ? (
              <span className="recognition-meta">Desfeito</span>
            ) : (
              <Button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await write(`/recognition/changes/${change.id}/undo`);
                  })
                }
              >
                Desfazer alteração
              </Button>
            )}
          </li>
        ))}
      </ul>
    );

  return (
    <div className="page-enter recognition-page">
      <PageHeader route title="Revisão assistida" />
      <section className="recognition-queue" aria-label="Sugestões pendentes">
        <div className="recognition-toolbar">
          <div className="recognition-heading">
            <h2>Sugestões pendentes</h2>
            {query.isSuccess && <span className="recognition-count">{items.length}</span>}
            <HelpTip
              label="Como funciona a revisão"
              text="Você pode escolher uma sugestão por lançamento. A revisão preserva as escolhas manuais."
            />
          </div>
          {items.length > 0 && (
            <div className="recognition-actions">
              <Button
                className="secondary"
                disabled={busy || !selection.length}
                onClick={() => void reject()}
              >
                Rejeitar sugestões
              </Button>
              <Button
                disabled={busy || !selection.length}
                onClick={() =>
                  void run(async () => {
                    setPreview(
                      await write<Preview>('/recognition/preview', {
                        signatures: selection,
                        counterpartyOverrides: selection.some(
                          (signature) => counterpartyOverrides[signature],
                        )
                          ? selection.flatMap((signature) =>
                              counterpartyOverrides[signature]
                                ? [{ signature, counterpartyId: counterpartyOverrides[signature] }]
                                : [],
                            )
                          : undefined,
                        categoryOverrides: selection.some(
                          (signature) => categoryOverrides[signature],
                        )
                          ? selection.flatMap((signature) =>
                              categoryOverrides[signature]
                                ? [{ signature, categoryId: categoryOverrides[signature] }]
                                : [],
                            )
                          : undefined,
                      }),
                    );
                  })
                }
              >
                {selection.length ? `Revisar (${selection.length})` : 'Revisar seleção'}
              </Button>
            </div>
          )}
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {query.isPending ? (
          <Loading />
        ) : query.isError ? (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        ) : items.length ? (
          <ul className="recognition-list">
            {items.map((item) => (
              <RecognitionRow
                key={item.signature}
                item={item}
                counterpartyEditor={
                  !item.cardName &&
                  counterparties.data?.some((agent) => agent.enabled) && (
                    <label>
                      Pessoa ou empresa
                      <Select
                        aria-label={`Alterar pessoa ou empresa de ${item.description}`}
                        value={counterpartyOverrides[item.signature] ?? ''}
                        disabled={busy}
                        onChange={(event) => {
                          const counterpartyId = event.target.value;
                          setCounterpartyOverrides((current) => ({
                            ...current,
                            [item.signature]: counterpartyId,
                          }));
                          updateSelection(item, true);
                        }}
                      >
                        <option value="">
                          {item.counterpartyName ?? 'Escolher pessoa ou empresa'}
                        </option>
                        {counterparties.data
                          .filter((agent) => agent.enabled)
                          .map((agent) => (
                            <option key={agent.id} value={agent.id}>
                              {agent.name}
                            </option>
                          ))}
                      </Select>
                    </label>
                  )
                }
                categoryEditor={
                  item.categoryId &&
                  !item.cardName &&
                  categories.isSuccess && (
                    <CategorySelect
                      aria-label={`Alterar categoria de ${item.description}`}
                      categories={categories.data}
                      type={item.transactionType ?? (item.amount < 0 ? 'expense' : 'income')}
                      emptyLabel="Usar categoria sugerida"
                      value={categoryOverrides[item.signature] ?? ''}
                      disabled={busy}
                      onChange={(event) => {
                        const categoryId = event.target.value;
                        setCategoryOverrides((current) => ({
                          ...current,
                          [item.signature]: categoryId,
                        }));
                        updateSelection(item, true);
                      }}
                    />
                  )
                }
                selection={{
                  checked: selection.includes(item.signature),
                  disabled: busy,
                  onChange: (checked) => updateSelection(item, checked),
                }}
              />
            ))}
          </ul>
        ) : (
          <EmptyState title="Nenhuma sugestão pendente" compact />
        )}
      </section>
      <details className="finance-disclosure recognition-history">
        <summary>
          <History size={16} aria-hidden="true" /> Alterações recentes
        </summary>
        <div className="recognition-history-content">
          {history}
          {changes.data?.length ? (
            <HelpTip
              label="Como desfazer uma alteração?"
              text="Desfaça vínculos de pagamento em Cartões. As demais alterações podem ser desfeitas aqui antes de uma nova edição."
            />
          ) : null}
        </div>
      </details>
      <Modal
        open={preview !== null}
        onOpenChange={(open) => !open && setPreview(null)}
        title="Conferir alterações"
      >
        {preview && (
          <FinanceForm
            label="Confirmar lote"
            onSubmit={async () => {
              await write(`/recognition/${preview.id}/confirm`);
              setPreview(null);
              setSelected([]);
              setCategoryOverrides({});
              setCounterpartyOverrides({});
            }}
          >
            <ul className="recognition-list recognition-preview">
              {preview.items.map((item) => (
                <RecognitionRow key={item.signature} item={item} />
              ))}
            </ul>
          </FinanceForm>
        )}
      </Modal>
    </div>
  );
}
