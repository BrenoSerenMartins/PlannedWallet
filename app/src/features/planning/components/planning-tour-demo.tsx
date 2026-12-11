import { useState } from 'react';
import { Button } from '../../../shared/ui/primitives';
import { MoneyField } from '../../../shared/ui/controls/money-field';
import { CheckboxField } from '../../../shared/ui/controls/checkbox-field';
import { money, parseMoney } from '../../../shared/formatting/money';

export const planningTourSteps = [
  {
    id: 'planning-summary',
    title: 'Planejamento · Entenda o mês',
    description:
      'Use o seletor de mês para comparar períodos. O resultado planejado é a diferença entre receitas e despesas previstas.',
  },
  {
    id: 'planning-copy',
    title: 'Planejamento · Copie o mês anterior',
    description:
      'Abra o menu de três pontos e escolha Copiar mês anterior. A opção aparece quando o mês anterior tem um plano salvo.',
  },
  {
    id: 'planning-categories',
    title: 'Planejamento · Edite grupos e categorias',
    description:
      'Em Preparar meu mês ou Editar planejamento, abra Receitas ou Despesas. Use + Grupo ou + Categoria, ou adicione uma categoria dentro do grupo.',
  },
  {
    id: 'planning-commitments',
    title: 'Planejamento · Faturas e aporte',
    description:
      'No editor, escolha as faturas que entram na previsão e defina um aporte. No menu de três pontos, abra a Agenda de compromissos para acompanhar vencimentos.',
  },
] as const;

export function PlanningTourDemo({ demo }: { demo: (typeof planningTourSteps)[number]['id'] }) {
  const [previous, setPrevious] = useState(false);
  const [detail, setDetail] = useState(false);
  const [copied, setCopied] = useState(false);
  const [group, setGroup] = useState('');
  const [category, setCategory] = useState('');
  const [groupName, setGroupName] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [budget, setBudget] = useState('450,00');
  const [inactive, setInactive] = useState(false);
  const [saved, setSaved] = useState(false);
  const [includeInvoice, setIncludeInvoice] = useState(true);
  const [contribution, setContribution] = useState('250,00');
  let available: number | null = null;
  try {
    available =
      150000 - (includeInvoice ? 32000 : 0) - (contribution ? parseMoney(contribution) : 0);
  } catch {
    // Keep the preview blank while the amount is incomplete.
  }

  return (
    <section className="workspace-tour-demo" aria-label="Demonstração do planejamento">
      <span className="workspace-tour-demo-label">Dados de exemplo</span>
      {demo === 'planning-summary' && (
        <>
          <Button
            type="button"
            className="secondary compact"
            onClick={() => setPrevious(!previous)}
          >
            {previous ? 'Ver dezembro' : 'Ver novembro'}
          </Button>
          <div className="workspace-tour-demo-row">
            <div>
              <strong>{previous ? 'Novembro' : 'Dezembro'}</strong>
              <small>Saldo projetado no fim do mês</small>
            </div>
            <strong className="workspace-tour-demo-amount">
              {money(previous ? 20000 : 170000)}
            </strong>
          </div>
          <small>Resultado planejado {money(previous ? 25000 : 150000)}</small>
          <small>
            {previous
              ? 'Novembro · Receitas realizadas R$ 3.500,00 · Despesas realizadas R$ 3.300,00'
              : 'Dezembro · Receitas realizadas R$ 2.800,00 · Despesas realizadas R$ 1.200,00'}
          </small>
          <Button
            type="button"
            className="secondary compact"
            aria-expanded={detail}
            onClick={() => setDetail(!detail)}
          >
            Conferir saldos
          </Button>
          {detail && (
            <div role="status">
              <p>
                Saldo trazido: {money(previous ? 0 : 20000)}. Resultado esperado:{' '}
                {money(previous ? 20000 : 150000)}.
              </p>
              <p>
                Você pode editar o saldo trazido. Os grupos de receitas e despesas mostram quanto
                foi previsto, realizado e quanto falta ou excedeu.
              </p>
            </div>
          )}
        </>
      )}
      {demo === 'planning-copy' && (
        <>
          <div className="workspace-tour-demo-row">
            <div>
              <strong>Novembro → Dezembro</strong>
              <small>Alimentação · {money(45000)} previstos em novembro</small>
            </div>
          </div>
          {copied ? (
            <p role="status">Dezembro recebeu {money(45000)} de previsão para Alimentação.</p>
          ) : (
            <Button
              type="button"
              className="secondary compact"
              onClick={() => (detail ? setCopied(true) : setDetail(true))}
            >
              {detail ? 'Confirmar cópia de exemplo' : 'Copiar mês anterior'}
            </Button>
          )}
          {detail && (
            <p className="field-help">
              Os valores previstos e o aporte são copiados. Se dezembro já tiver previsões, elas são
              substituídas. Os lançamentos e as notas são preservados. Os cartões selecionados
              entram com os valores do novo mês.
            </p>
          )}
        </>
      )}
      {demo === 'planning-categories' && (
        <>
          <div className="workspace-tour-demo-fields">
            <label>
              Novo grupo
              <input
                value={group}
                maxLength={60}
                placeholder="Ex.: Casa"
                onChange={(event) => setGroup(event.target.value)}
              />
            </label>
            <label>
              Nova categoria
              <input
                value={category}
                maxLength={60}
                placeholder="Ex.: Internet"
                onChange={(event) => setCategory(event.target.value)}
              />
            </label>
          </div>
          <div className="inline-actions">
            <Button
              type="button"
              className="secondary compact"
              disabled={!group.trim()}
              onClick={() => {
                setGroupName(group.trim());
                setSaved(false);
              }}
            >
              + Grupo de exemplo
            </Button>
            <Button
              type="button"
              className="secondary compact"
              disabled={!category.trim()}
              onClick={() => {
                setGroupName(group.trim() || groupName);
                setCategoryName(category.trim());
                setInactive(false);
                setSaved(false);
              }}
            >
              + Categoria de exemplo
            </Button>
          </div>
          {groupName && !categoryName && (
            <p role="status">Grupo {groupName} disponível no exemplo.</p>
          )}
          {categoryName && (
            <>
              <strong>
                {groupName || 'Sem grupo'} · {categoryName}
              </strong>
              <label>
                Valor previsto (R$)
                <MoneyField
                  value={budget}
                  onValueChange={(value) => {
                    setBudget(value);
                    setSaved(false);
                  }}
                  disabled={inactive}
                />
              </label>
              <div className="inline-actions">
                <Button
                  type="button"
                  className="secondary compact"
                  onClick={() => {
                    setInactive(!inactive);
                    setSaved(false);
                  }}
                >
                  {inactive ? 'Reativar' : 'Desativar neste mês'}
                </Button>
                <Button type="button" className="secondary compact" onClick={() => setSaved(true)}>
                  Salvar exemplo
                </Button>
              </div>
              {saved && (
                <p role="status">
                  {inactive
                    ? 'Categoria desativada neste mês de exemplo.'
                    : 'Previsão salva no exemplo.'}
                </p>
              )}
            </>
          )}
          <p className="field-help">
            Deixe o valor em branco para retirar a previsão ou informe zero para planejar R$ 0,00.
            Desativar vale só para o mês escolhido e preserva o histórico.
          </p>
        </>
      )}
      {demo === 'planning-commitments' && (
        <>
          <CheckboxField checked={includeInvoice} onChange={setIncludeInvoice}>
            Incluir fatura de {money(32000)}
          </CheckboxField>
          <label>
            Aporte planejado (R$)
            <MoneyField value={contribution} onValueChange={setContribution} />
          </label>
          <div className="workspace-tour-demo-row" role="status">
            <div>
              <strong>Resultado após aporte</strong>
              <small>No exemplo, o mês parte de {money(150000)} antes da fatura e do aporte.</small>
            </div>
            <strong className="workspace-tour-demo-amount">
              {available === null ? '—' : money(available)}
            </strong>
          </div>
        </>
      )}
    </section>
  );
}
