import type { Category, Counterparty } from '../../../shared/api/resources';
export function RuleSummary({
  agent,
  accountId,
  category,
  categories,
  type,
}: {
  agent?: Counterparty;
  accountId: string;
  category: string;
  categories: Category[];
  type: string;
}) {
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
      <span>
        Nesta conta, vale para o histórico e os próximos lançamentos de{' '}
        {agent?.name || 'quem você cadastrou'}. Categorias manuais são preservadas.
      </span>
    </div>
  );
}
