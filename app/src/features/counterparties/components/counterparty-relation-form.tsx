import { RuleSummary } from './rule-summary';
import { Select } from '../../../shared/ui/controls/select';
import { useState } from 'react';
import type { Account, Category, Counterparty } from '../../../shared/api/resources';
import { CategorySelect } from '../../../shared/ui/category-select';
import { Button } from '../../../shared/ui/primitives';
export function CounterpartyRelationForm({
  agent,
  accounts,
  categories,
  busy,
  onSave,
}: {
  agent: Counterparty;
  accounts: Account[];
  categories: Category[];
  busy: boolean;
  onSave: (value: unknown) => Promise<void>;
}) {
  const [accountId, setAccount] = useState(accounts.find((a) => !a.archived)?.id ?? '');
  const [sourceKind, setSource] = useState('account_statement');
  const [transactionType, setType] = useState<'income' | 'expense'>('expense');
  const [value, setValue] = useState('');
  const [categoryId, setCategory] = useState('');
  return (
    <details className="secondary-disclosure">
      <summary>Criar regra de categoria</summary>
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void onSave({
            accountId,
            sourceKind,
            identifierKind: 'description',
            transactionType,
            value,
            categoryId,
          });
        }}
      >
        <div className="form-grid">
          <label>
            Conta da regra
            <Select required value={accountId} onChange={(e) => setAccount(e.target.value)}>
              <option value="">Selecione</option>
              {accounts
                .filter((a) => !a.archived)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </Select>
          </label>
          <label>
            Origem do lançamento
            <Select value={sourceKind} onChange={(e) => setSource(e.target.value)}>
              <option value="account_statement">Extrato bancário</option>
              <option value="benefit_statement">Extrato de benefício</option>
              <option value="manual">Lançamento manual</option>
            </Select>
          </label>
        </div>
        <label>
          Descrição como aparece no extrato
          <input
            required
            minLength={3}
            maxLength={500}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Pix enviado Supermercado ABC"
          />
        </label>
        <div className="form-grid">
          <label>
            Tipo da regra
            <Select
              value={transactionType}
              onChange={(e) => {
                setType(e.target.value as 'income' | 'expense');
                setCategory('');
              }}
            >
              <option value="expense">Despesa</option>
              <option value="income">Receita</option>
            </Select>
          </label>
          <label>
            Categoria automática
            <CategorySelect
              categories={categories}
              type={transactionType}
              value={categoryId}
              onChange={(e) => setCategory(e.target.value)}
            />
          </label>
        </div>
        {categoryId && accountId ? (
          <RuleSummary
            description={value}
            sourceKind={sourceKind}
            agent={agent}
            categories={categories}
            category={categoryId}
            accountId={accountId}
            type={transactionType}
          />
        ) : (
          <p className="field-help">
            Escolha a categoria para o histórico e os próximos lançamentos desta conta.
          </p>
        )}
        <Button disabled={busy || !accountId || !categoryId || !value.trim()}>
          Aplicar regra ao histórico
        </Button>
      </form>
    </details>
  );
}
