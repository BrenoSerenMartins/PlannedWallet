import { CategoryOrigin } from '../../../shared/ui/category-origin';
import { CheckboxField } from '../../../shared/ui/controls/checkbox-field';
import { useQuery } from '@tanstack/react-query';
import { request } from '../../../shared/api/client';
import type { CardsSummary } from '../../../shared/api/resources';
import { MonthPicker } from '../../../shared/ui/controls/month-picker';
import { Select } from '../../../shared/ui/controls/select';
import { ImportCounterpartyEditor } from './import-counterparty-editor';
import type { Account, ImportItem, Category } from '../../../shared/api/resources';
import { CategorySelect } from '../../../shared/ui/category-select';
import { money, shortDate } from '../../../shared/formatting/money';
import { SettlementDetails } from '../../../shared/ui/settlement-details';
export function ImportReviewRow({
  item,
  accountId,
  sourceKind,
  disabled,
  categories,
  pockets = [],
  onReview,
}: {
  item: ImportItem;
  accountId: string;
  sourceKind: string;
  disabled: boolean;
  categories: Category[];
  pockets?: Account[];
  onReview: (
    item: ImportItem,
    change: Partial<
      Pick<
        ImportItem,
        | 'pocketId'
        | 'pocketReferenceKey'
        | 'pocketReferenceCovered'
        | 'cardId'
        | 'cardBillMonth'
        | 'counterpartyId'
        | 'counterpartyName'
        | 'rememberCategory'
        | 'rememberCounterparty'
        | 'selected'
        | 'transactionType'
        | 'categoryId'
        | 'linkedTransactionId'
        | 'confirmNew'
        | 'refundOfId'
      >
    >,
  ) => Promise<void>;
}) {
  const cards = useQuery({
    queryKey: ['cards', 'import-picker'],
    queryFn: () => request<CardsSummary>('/cards'),
    enabled: !disabled && item.amount < 0,
  });
  const locked = disabled || item.duplicateLocked;
  return (
    <tr className={item.duplicateLocked ? 'duplicate-row' : !item.selected ? 'excluded' : ''}>
      <td data-label="Incluir">
        <CheckboxField
          className="review-select-target"
          label={`Selecionar movimento ${item.sourceRow}`}
          checked={item.selected}
          disabled={locked || item.action === 'review'}
          onChange={(checked) => void onReview(item, { selected: checked })}
        />
      </td>
      <td data-label="Movimento">
        <span className="review-date">{shortDate(item.transactionDate)}</span>
        <strong>{item.description}</strong>
        {item.action && (
          <span className="badge">
            {
              {
                create: item.metadata
                  ? 'Novo · conciliado pelo EDI'
                  : 'Novo · pendente de conciliação',
                reconcile: 'Conciliar lançamento existente',
                recorded: 'Já registrado',
                review: 'Revisão necessária',
                ignore: 'Sem novo lançamento',
              }[item.action]
            }
          </span>
        )}
        {item.independentRefund && (
          <button
            type="button"
            className="secondary"
            disabled={locked}
            onClick={() =>
              void onReview(item, {
                confirmNew: true,
                selected: true,
                transactionType: item.amount < 0 ? 'expense' : 'income',
                refundOfId: null,
              })
            }
          >
            {item.amount < 0 ? 'Manter como despesa' : 'Manter como receita'}
          </button>
        )}
        {!!item.refundCandidates?.length && !item.duplicateLocked && (
          <label>
            Operação original da devolução
            <Select
              aria-label={`Origem da devolução ${item.sourceRow}`}
              value={item.refundOfId ?? ''}
              disabled={locked}
              onChange={(event) =>
                void onReview(item, { refundOfId: event.target.value || null, selected: true })
              }
            >
              <option value="">Selecione a compra ou receita original</option>
              {item.refundCandidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.description}
                </option>
              ))}
            </Select>
          </label>
        )}
        {item.refundOfId && (
          <span className="badge">Devolução vinculada · reduz a categoria original</span>
        )}
        {item.categoryId && !item.classificationRuleId && (
          <CategoryOrigin origin={item.categoryOrigin} />
        )}
        {item.classificationRuleId && (
          <span className="badge">Categoria automática · regra salva</span>
        )}
        {item.action === 'create' &&
          !locked &&
          !item.refundOfId &&
          ['income', 'expense'].includes(item.transactionType) && (
            <ImportCounterpartyEditor
              categories={categories}
              key={`${item.id}-${item.counterpartyId ?? ''}`}
              item={item}
              accountId={accountId}
              sourceKind={sourceKind}
              onReview={onReview}
            />
          )}
        {item.actionReason && <p className="field-help">{item.actionReason}</p>}
        {item.action === 'review' && !!item.candidateDescriptions?.length && (
          <label>
            Vincular ao movimento existente
            <Select
              aria-label={`Vínculo do movimento ${item.sourceRow}`}
              value={item.linkedTransactionId ?? ''}
              disabled={locked}
              onChange={(event) =>
                void onReview(item, {
                  linkedTransactionId:
                    event.target.value === '__new' ? null : event.target.value || null,
                  confirmNew: event.target.value === '__new',
                  selected: true,
                })
              }
            >
              <option value="">Escolha uma ação para conferir</option>
              <option value="__new">É outro movimento: criar novo</option>
              {item.candidateDescriptions.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.description}
                </option>
              ))}
            </Select>
          </label>
        )}
        {item.duplicateLocked && !item.action ? (
          <span className="badge">
            Duplicata bloqueada ·{' '}
            {item.duplicateReason === 'same_statement' ? 'repetida no arquivo' : 'já registrada'}
          </span>
        ) : (
          !item.action &&
          item.duplicateCandidate && (
            <span className="badge warning">Semelhança encontrada · confira a origem</span>
          )
        )}
        <details className="movement-details">
          <summary>Referência e detalhes</summary>
          <p>
            Referência: {item.sourceOperationId ?? 'Não informada'} · Linha {item.sourceRow}
          </p>
        </details>
        <SettlementDetails metadata={item.metadata} />
      </td>
      <td data-label="Classificação">
        <Select
          aria-label={`Tipo do movimento ${item.sourceRow}`}
          value={item.transactionType}
          disabled={locked || !!item.refundOfId}
          onChange={(e) =>
            void onReview(item, {
              transactionType: e.target.value as ImportItem['transactionType'],
              pocketId: null,
              cardId: null,
              cardBillMonth: null,
              categoryId: null,
              selected: true,
            })
          }
        >
          {item.refundOfId && (
            <option value={item.transactionType}>
              {item.transactionType === 'expense' ? 'Devolução de despesa' : 'Devolução de receita'}
            </option>
          )}
          {item.transactionType === 'unclassified' && (
            <option value="unclassified">A revisar</option>
          )}
          {item.amount > 0 ? (
            <option value="income">Receita</option>
          ) : (
            <option value="expense">Despesa</option>
          )}
          <option value="transfer">Transferência</option>
        </Select>
        {item.pocketMovement && (
          <label>
            Cofrinho
            <Select
              aria-label={`Cofrinho do movimento ${item.sourceRow}`}
              value={item.pocketId === null ? 'neutral' : (item.pocketId ?? '')}
              disabled={locked}
              onChange={(event) =>
                void onReview(item, {
                  pocketId: event.target.value === 'neutral' ? null : event.target.value,
                })
              }
            >
              <option value="" disabled>
                Escolher destino
              </option>
              <option value="neutral">Movimentação neutra sem cofrinho</option>
              {pockets.map((pocket) => (
                <option key={pocket.id} value={pocket.id}>
                  {pocket.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        {item.pocketReferenceKey && (
          <label>
            Já consta no saldo de referência do cofrinho?
            <Select
              aria-label={`Saldo de referência do movimento ${item.sourceRow}`}
              value={
                item.pocketReferenceCovered === undefined ? '' : String(item.pocketReferenceCovered)
              }
              disabled={locked}
              onChange={(event) =>
                void onReview(item, {
                  pocketReferenceKey: item.pocketReferenceKey,
                  pocketReferenceCovered: event.target.value === 'true',
                })
              }
            >
              <option value="" disabled>
                Escolher
              </option>
              <option value="true">Sim, já consta</option>
              <option value="false">Não, aplicar ao saldo</option>
            </Select>
          </label>
        )}
        {['income', 'expense'].includes(item.transactionType) && (
          <CategorySelect
            aria-label={`Categoria do movimento ${item.sourceRow}`}
            categories={categories}
            type={item.transactionType}
            cardOptions={
              item.amount < 0 && ['create', 'reconcile'].includes(item.action)
                ? cards.data?.cards.filter((c) => !c.archived)
                : []
            }
            value={item.cardId ? `card:${item.cardId}` : (item.categoryId ?? '')}
            disabled={locked || !!item.refundOfId}
            onChange={(e) =>
              void onReview(
                item,
                e.target.value.startsWith('card:')
                  ? {
                      cardId: e.target.value.slice(5),
                      cardBillMonth:
                        cards.data?.cards
                          .find((c) => c.id === e.target.value.slice(5))
                          ?.bills.filter((b) => b.remaining >= Math.abs(item.amount))
                          .sort(
                            (a, b) =>
                              Number(b.month === item.transactionDate.slice(0, 7)) -
                                Number(a.month === item.transactionDate.slice(0, 7)) ||
                              a.month.localeCompare(b.month),
                          )[0]?.month ?? item.transactionDate.slice(0, 7),
                      categoryId: null,
                      rememberCategory: false,
                    }
                  : { categoryId: e.target.value || null, cardId: null, cardBillMonth: null },
              )
            }
          />
        )}
        {!!item.cardId && (
          <label>
            Fatura de vencimento
            <MonthPicker
              clearable={false}
              value={item.cardBillMonth ?? item.transactionDate.slice(0, 7)}
              disabled={locked}
              onChange={(e) => void onReview(item, { cardBillMonth: e.target.value })}
            />
          </label>
        )}
      </td>
      <td data-label="Valor" className="numeric">
        {money(item.amount)}
      </td>
    </tr>
  );
}
