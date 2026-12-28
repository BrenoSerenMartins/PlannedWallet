import { Select } from '../../../shared/ui/controls/select';
import { ContactRound } from 'lucide-react';
import { CounterpartyIdentityForm } from './counterparty-identity-form';
import { CounterpartyRelationForm } from './counterparty-relation-form';
import { ClassificationRuleEditor } from './classification-rule-editor';
import { useState } from 'react';
import type { Account, Category, Counterparty } from '../../../shared/api/resources';
import { EmptyState, Button } from '../../../shared/ui/primitives';
export function CounterpartyPanel({
  agent,
  accounts,
  cards,
  onPaymentCardChange,
  categories,
  busy,
  rename,
  toggle,
  toggleRule,
  removeIdentifier,
  relate,
  link,
}: {
  agent: Counterparty;
  accounts: Account[];
  cards: { id: string; name: string }[];
  onPaymentCardChange: (cardId: string | null) => void;
  categories: Category[];
  busy: boolean;
  rename: (name: string) => void;
  toggle: () => void;
  toggleRule: (id: string, enabled: boolean, version: number, categoryId?: string) => void;
  relate: (value: unknown) => Promise<void>;
  link: (value: unknown) => Promise<void>;
  removeIdentifier: (id: string) => void;
}) {
  const [name, setName] = useState(agent.name);
  const sources: Record<string, string> = {
    manual: 'Manual',
    account_statement: 'Extrato',
    settlement: 'EDI antigo',
    benefit_statement: 'Benefício',
  };
  const activeRules = agent.rules.filter((rule) => rule.enabled).length;
  return (
    <details className="panel counterparty-panel">
      <summary>
        <span className="counterparty-avatar" aria-hidden="true">
          <ContactRound size={18} />
        </span>
        <strong>{agent.name}</strong>
        {!agent.enabled && <small>Desativado</small>}
        <span className="counterparty-rule-count">
          {activeRules} {activeRules === 1 ? 'regra' : 'regras'}
        </span>
      </summary>
      <div className="form-stack counterparty-content">
        <div className="form-grid counterparty-profile">
          <label>
            Nome
            <input maxLength={150} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="form-actions">
            <Button
              className="secondary compact"
              disabled={busy || !name.trim() || name === agent.name}
              onClick={() => rename(name)}
            >
              Salvar nome
            </Button>
            <Button className="secondary compact" disabled={busy} onClick={toggle}>
              {agent.enabled ? 'Desativar cadastro' : 'Ativar cadastro'}
            </Button>
          </div>
        </div>
        {agent.enabled && (
          <>
            <CounterpartyIdentityForm accounts={accounts} busy={busy} onSave={link} />
            <label>
              Cartão para pagamentos no extrato
              <Select
                value={agent.paymentCardId ?? ''}
                disabled={busy || !navigator.onLine}
                onChange={(event) => onPaymentCardChange(event.target.value || null)}
              >
                <option value="">Sem vínculo com cartão</option>
                {agent.paymentCardId && !cards.some(({ id }) => id === agent.paymentCardId) && (
                  <option value={agent.paymentCardId}>Cartão indisponível</option>
                )}
                {cards.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
              <small className="field-help">
                Use um identificador do extrato para reconhecer os pagamentos deste cartão.
              </small>
            </label>
            <CounterpartyRelationForm
              agent={agent}
              accounts={accounts}
              categories={categories}
              busy={busy}
              onSave={relate}
            />
          </>
        )}
        <section className="counterparty-content-section">
          <h3>Regras de categoria</h3>
          {!agent.rules.length && (
            <p className="field-help">
              Ao categorizar um lançamento, marque a opção de lembrar para criar uma regra.
            </p>
          )}
          {agent.rules.map((rule) => (
            <div className="counterparty-rule" key={rule.id}>
              <span>
                <strong>
                  {categories.find((c) => c.id === rule.categoryId)?.name ?? 'Categoria arquivada'}
                </strong>
                <small>
                  {accounts.find((a) => a.id === rule.accountId)?.name ?? 'Conta'} ·{' '}
                  {rule.transactionType === 'expense' ? 'Despesas' : 'Receitas'}
                </small>
              </span>
              <ClassificationRuleEditor
                key={`${rule.id}-${rule.version}`}
                rule={rule}
                categories={categories}
                busy={busy}
                onChange={(enabled, categoryId) =>
                  toggleRule(rule.id, enabled, rule.version, categoryId)
                }
              />
            </div>
          ))}
        </section>
        <section className="counterparty-content-section">
          <h3>Descrições de reconhecimento</h3>
          <p className="field-help">
            Várias descrições podem representar a mesma pessoa ou estabelecimento. Acentos, espaços
            e pontuação não alteram o reconhecimento. Remover um vínculo preserva o histórico.
          </p>
          {agent.identifiers.map((identifier) => (
            <div className="counterparty-rule" key={identifier.id}>
              <span>
                <strong>{identifier.value}</strong>
                <small>
                  {identifier.identifierKind === 'store_id' ? 'ID da loja · ' : ''}
                  {identifier.enabled
                    ? sources[identifier.sourceKind]
                    : 'Reconhecimento desativado'}{' '}
                  · {accounts.find((a) => a.id === identifier.accountId)?.name ?? 'Conta'}
                </small>
              </span>
              <Button
                className="secondary compact"
                disabled={busy || !identifier.enabled}
                onClick={() => removeIdentifier(identifier.id)}
              >
                Remover identificação
              </Button>
            </div>
          ))}
          {!agent.identifiers.length && <EmptyState title="Nenhuma identificação salva" compact />}
        </section>
      </div>
    </details>
  );
}
