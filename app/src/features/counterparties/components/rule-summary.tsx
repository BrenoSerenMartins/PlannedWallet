import { useEffect, useState } from 'react';
import { request, jsonBody } from '../../../shared/api/client';
import type { Category, Counterparty } from '../../../shared/api/resources';
export function RuleSummary({
  agent,
  description,
  sourceKind,
  excludeId,
  storeId,
  agentId,
  accountId,
  category,
  categories,
  type,
}: {
  agent?: Counterparty;
  description: string;
  sourceKind: string;
  excludeId?: string;
  storeId?: string | null;
  agentId?: string;
  accountId: string;
  category: string;
  categories: Category[];
  type: string;
}) {
  const value = (sourceKind === 'settlement' && storeId) || description.trim();
  const body = jsonBody({
    accountId,
    categoryId: category,
    transactionType: type,
    sourceKind,
    value,
    excludeId,
    counterpartyId: agentId === 'new' ? undefined : (agentId ?? agent?.id),
    identifierKind: sourceKind === 'settlement' && storeId ? 'store_id' : 'description',
  });
  const old = agent?.rules?.find(
    (r) => r.accountId === accountId && r.transactionType === type && r.enabled,
  );
  const label = (id: string) => categories.find((c) => c.id === id)?.name;
  return (
    <div className="rule-summary" role="status">
      <strong>
        {old && old.categoryId !== category
          ? 'Substitui a regra de ' + (label(old.categoryId) ?? 'categoria anterior') + ' por '
          : type === 'expense'
            ? 'Despesas → '
            : 'Receitas → '}
        {label(category) ?? 'Categoria escolhida'}
      </strong>
      <RuleImpact value={value} body={body} />
      <span>
        Nesta conta, vale para o histórico e os próximos lançamentos de{' '}
        {agent?.name || 'quem você cadastrou'}. Categorias manuais são preservadas.
      </span>
    </div>
  );
}

export function RuleImpact({
  value,
  body,
  existing,
}: {
  value: string;
  body?: string;
  existing?: string;
}) {
  const key = existing ?? body ?? '';
  const [preview, setPreview] = useState<{ body: string; count?: number }>();
  useEffect(() => {
    if (!value) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void request<{ updated: number }>(existing ?? '/counterparties/rule-preview', {
        method: existing ? 'GET' : 'POST',
        body,
        signal: controller.signal,
      })
        .then((result) => {
          if (!controller.signal.aborted) setPreview({ body: key, count: result.updated });
        })
        .catch(() => {
          if (!controller.signal.aborted) setPreview({ body: key });
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [body, value, key, existing]);
  const count = preview?.count;
  return (
    <span className="rule-count" aria-live="polite">
      {!value
        ? 'Informe a descrição para ver a prévia.'
        : preview?.body !== key
          ? 'Conferindo o histórico…'
          : count === undefined
            ? 'Prévia indisponível. A regra ainda pode alterar o histórico.'
            : count === 0
              ? 'Nenhum lançamento anterior será alterado.'
              : count === 1
                ? '1 lançamento anterior será atualizado.'
                : count + ' lançamentos anteriores serão atualizados.'}
    </span>
  );
}
