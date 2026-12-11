import { useState } from 'react';
import { Bell, Check, CreditCard, FileText, FolderTree, Search, Upload } from 'lucide-react';
import { Select } from '../../../shared/ui/controls/select';
import { Button } from '../../../shared/ui/primitives';
import { money } from '../../../shared/formatting/money';

export const tourDemos = [
  {
    id: 'imports',
    title: 'Importação',
    description: 'Envie extratos ou faturas e confira o que foi identificado antes de confirmar.',
  },
  {
    id: 'transactions',
    title: 'Consultar transações',
    description: 'Encontre lançamentos pelo nome e confira a data, categoria e valor no Extrato.',
  },
  {
    id: 'categories',
    title: 'Definir categorias',
    description:
      'Organize despesas e receitas por categoria e acompanhe os totais no Planejamento.',
  },
  {
    id: 'cards',
    title: 'Criar um cartão',
    description:
      'Cadastre o cartão com os dias de fechamento e vencimento para acompanhar as faturas.',
  },
  {
    id: 'notifications',
    title: 'Notificações',
    description:
      'Abra o sino para ver alertas de faturas e orçamento. Os avisos no celular dependem da permissão do dispositivo.',
  },
] as const;

type Demo = (typeof tourDemos)[number]['id'];

const transactions = [
  { description: 'Padaria da Praça', details: '08/12 · Alimentação', amount: -2850 },
  { description: 'Mercado do Bairro', details: '09/12 · Alimentação', amount: -12490 },
  { description: 'Salário', details: '05/12 · Renda', amount: 350000 },
];

export function WorkspaceTourDemo({ demo }: { demo: Demo }) {
  const [complete, setComplete] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [customCategory, setCustomCategory] = useState('');
  const [cardName, setCardName] = useState('Cartão de exemplo');
  const [closing, setClosing] = useState('5');
  const [due, setDue] = useState('10');
  const validDays = [closing, due].every(
    (day) => /^\d{1,2}$/.test(day) && Number(day) >= 1 && Number(day) <= 31,
  );
  const filtered = transactions.filter(({ description }) =>
    description.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')),
  );

  return (
    <section className="workspace-tour-demo" aria-label="Demonstração com dados fictícios">
      <span className="workspace-tour-demo-label">Dados de exemplo</span>

      {demo === 'imports' && (
        <>
          <div className="workspace-tour-demo-row">
            <FileText size={18} aria-hidden="true" />
            <div>
              <strong>extrato-exemplo.csv</strong>
              <small>Conta pessoal · Dezembro</small>
            </div>
          </div>
          {complete ? (
            <p role="status">3 movimentos identificados. Aguardando revisão.</p>
          ) : (
            <Button type="button" className="secondary compact" onClick={() => setComplete(true)}>
              <Upload size={16} aria-hidden="true" /> Simular importação
            </Button>
          )}
        </>
      )}

      {demo === 'transactions' && (
        <>
          <label>
            Buscar no extrato de exemplo
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Ex.: Mercado"
            />
          </label>
          <ul className="workspace-tour-demo-list">
            {filtered.map(({ description, details, amount }) => (
              <li key={description} className="workspace-tour-demo-row">
                <div>
                  <strong>{description}</strong>
                  <small>{details}</small>
                </div>
                <strong className="workspace-tour-demo-amount">{money(amount)}</strong>
              </li>
            ))}
          </ul>
          {!filtered.length && (
            <p role="status">
              <Search size={14} aria-hidden="true" /> Nenhum lançamento encontrado.
            </p>
          )}
        </>
      )}

      {demo === 'categories' && (
        <>
          <div className="workspace-tour-demo-row">
            <FolderTree size={18} aria-hidden="true" />
            <div>
              <strong>Mercado do Bairro</strong>
              <small>Despesa de {money(12490)}</small>
            </div>
          </div>
          <label>
            Categoria de exemplo
            <Select value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">Sem categoria</option>
              <option value="Alimentação">Alimentação</option>
              <option value="Outros gastos">Outros gastos</option>
              {customCategory && <option value={customCategory}>{customCategory}</option>}
            </Select>
          </label>
          {category && <p role="status">O lançamento aparece em {category} no exemplo.</p>}
          <label>
            Criar categoria de exemplo
            <input
              value={categoryName}
              maxLength={60}
              onChange={(event) => setCategoryName(event.target.value)}
              placeholder="Ex.: Moradia"
            />
          </label>
          <Button
            type="button"
            className="secondary compact"
            disabled={!categoryName.trim()}
            onClick={() => {
              const name = categoryName.trim();
              if (['Alimentação', 'Outros gastos'].includes(name)) {
                setCategory(name);
              } else {
                setCustomCategory(name);
                setCategory(name);
              }
              setCategoryName('');
            }}
          >
            Simular criação
          </Button>
        </>
      )}

      {demo === 'cards' && (
        <>
          {complete ? (
            <div className="workspace-tour-demo-row" role="status">
              <CreditCard size={18} aria-hidden="true" />
              <div>
                <strong>{cardName.trim()}</strong>
                <small>
                  Fecha dia {closing} · Vence dia {due}
                </small>
              </div>
            </div>
          ) : (
            <>
              <label>
                Nome do cartão de exemplo
                <input
                  value={cardName}
                  maxLength={60}
                  onChange={(event) => setCardName(event.target.value)}
                />
              </label>
              <div className="workspace-tour-demo-fields">
                <label>
                  Fecha no dia
                  <input
                    inputMode="numeric"
                    maxLength={2}
                    value={closing}
                    onChange={(event) => setClosing(event.target.value)}
                  />
                </label>
                <label>
                  Vence no dia
                  <input
                    inputMode="numeric"
                    maxLength={2}
                    value={due}
                    onChange={(event) => setDue(event.target.value)}
                  />
                </label>
              </div>
              <Button
                type="button"
                className="secondary compact"
                disabled={!cardName.trim() || !validDays}
                onClick={() => setComplete(true)}
              >
                Simular cadastro
              </Button>
            </>
          )}
        </>
      )}

      {demo === 'notifications' && (
        <>
          <div className="workspace-tour-demo-row">
            <Bell size={18} aria-hidden="true" />
            <div>
              <strong>Fatura prestes a vencer</strong>
              <small>Cartão de exemplo · Vence dia 10</small>
            </div>
          </div>
          {complete ? (
            <p role="status">Aviso de exemplo marcado como lido.</p>
          ) : (
            <Button type="button" className="secondary compact" onClick={() => setComplete(true)}>
              <Check size={16} aria-hidden="true" /> Marcar como lido
            </Button>
          )}
        </>
      )}
    </section>
  );
}
