import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, CreditCard, PiggyBank, Plus } from 'lucide-react';
import { useState } from 'react';
import { AccountMark } from '../../shared/branding/account-mark';
import { useAuth } from '../auth/auth-provider';
import { request } from '../../shared/api/client';
import type { Account, CardsSummary } from '../../shared/api/resources';
import { useFinanceWrite } from '../../shared/api/use-finance-write';
import { useFinancialVisibility } from '../../shared/privacy/financial-visibility';
import { dateToday, money, parseMoney, shortDate } from '../../shared/formatting/money';
import { FinanceForm } from '../../shared/ui/finance-forms';
import { Button, EmptyState, ErrorState, Loading, Modal } from '../../shared/ui/primitives';
import { ViewSwitcher } from '../../shared/ui/view-switcher';
import { TransactionsPage } from '../transactions/transactions-page';
import { BalanceHistoryPanel } from './components/balance-history-panel';
import './account-detail.css';

export function AccountDetailPage() {
  const { accountId } = useParams();
  const { session } = useAuth();
  const [params, setParams] = useSearchParams();
  const accounts = useQuery({
    queryKey: [session?.user.id, 'accounts'],
    queryFn: () => request<Account[]>('/accounts'),
  });
  const { visible } = useFinancialVisibility();
  const [history, setHistory] = useState(false);
  const account = accounts.data?.find((item) => item.id === accountId);
  const base = account?.parentAccountId
    ? accounts.data?.find((item) => item.id === account.parentAccountId)
    : account;
  const pockets = base
    ? (accounts.data?.filter((item) => item.parentAccountId === base.id && !item.archived) ?? [])
    : [];
  const bankAccount = base && ['checking', 'savings'].includes(base.type);
  const view =
    !account?.parentAccountId && bankAccount && params.get('view') === 'pockets'
      ? 'pockets'
      : !account?.parentAccountId && bankAccount && params.get('view') === 'cards'
        ? 'cards'
        : 'transactions';
  const display = (amount: number) => (visible ? money(amount) : '••••••');
  if (accounts.isPending) return <Loading />;
  if (accounts.isError)
    return <ErrorState error={accounts.error} retry={() => void accounts.refetch()} />;
  if (!account)
    return (
      <EmptyState
        title="Conta não encontrada"
        action={<Link to="/accounts">Voltar para contas</Link>}
      />
    );
  return (
    <div className="account-detail-page">
      <div className="account-detail-header">
        <Link
          className="text-button"
          to={
            account.parentAccountId
              ? `/accounts/${account.parentAccountId}?view=pockets`
              : '/accounts'
          }
        >
          ← {account.parentAccountId ? (base?.name ?? 'Conta') : 'Contas'}
        </Link>
        <div className="account-detail-identity">
          <AccountMark account={account} />
          <h1>{account.name}</h1>
        </div>
      </div>
      <dl className="account-detail-totals">
        <div className="panel">
          <dt>{account.parentAccountId ? 'Saldo no cofrinho' : 'Saldo registrado'}</dt>
          <dd>{display(account.balance)}</dd>
        </div>
        {bankAccount && !account.parentAccountId && (
          <div className="panel">
            <dt>Nos cofrinhos</dt>
            <dd>{display(pockets.reduce((sum, pocket) => sum + pocket.balance, 0))}</dd>
          </div>
        )}
      </dl>
      {bankAccount && !account.parentAccountId && (
        <ViewSwitcher
          label="Seções desta conta"
          value={view}
          options={[
            { value: 'transactions', label: 'Movimentações' },
            { value: 'pockets', label: 'Cofrinhos' },
            { value: 'cards', label: 'Cartões vinculados' },
          ]}
          onChange={(value) => setParams(value === 'transactions' ? {} : { view: value })}
        />
      )}
      {account.parentAccountId && (
        <div>
          <Button className="secondary compact" onClick={() => setHistory(true)}>
            Histórico de saldo
          </Button>
          <Modal open={history} onOpenChange={setHistory} title="Histórico de saldo do cofrinho">
            {history && (
              <BalanceHistoryPanel
                account={account}
                onChanged={() => {
                  setHistory(false);
                  void accounts.refetch();
                }}
              />
            )}
          </Modal>
        </div>
      )}
      {view === 'transactions' && <TransactionsPage key={account.id} scopedAccount={account.id} />}
      {view === 'pockets' && <Pockets account={account} pockets={pockets} display={display} />}
      {view === 'cards' && <LinkedCards account={account} />}
    </div>
  );
}

function Pockets({
  account,
  pockets,
  display,
}: {
  account: Account;
  pockets: Account[];
  display: (amount: number) => string;
}) {
  const write = useFinanceWrite();
  const [editor, setEditor] = useState<Account | 'new'>();
  return (
    <section className="account-pockets">
      <header className="account-pocket-heading">
        <h2>Cofrinhos</h2>
        <Button className="secondary compact" onClick={() => setEditor('new')}>
          <Plus size={16} /> Novo cofrinho
        </Button>
      </header>
      {!pockets.length && (
        <EmptyState icon={<PiggyBank size={20} />} title="Nenhum cofrinho vinculado">
          Cadastre os cofrinhos desta conta para vinculá-los aos aportes e resgates do extrato.
        </EmptyState>
      )}
      {pockets.map((pocket) => (
        <article className="panel account-pocket-row" key={pocket.id}>
          <div className="account-pocket-identity">
            <AccountMark account={pocket} />
            <div>
              <h3>
                <Link to={`/accounts/${pocket.id}`}>{pocket.name}</Link>
              </h3>
              <small>
                {pocket.balanceBasis?.referenceDate
                  ? `Saldo de referência em ${shortDate(pocket.balanceBasis.referenceDate)}`
                  : 'Sem saldo de referência'}
              </small>
            </div>
          </div>
          <strong>{display(pocket.balance)}</strong>
          <div className="inline-actions">
            <Button className="secondary compact" onClick={() => setEditor(pocket)}>
              Ajustar saldo
            </Button>
            <Link
              className="icon-button"
              aria-label={`Ver movimentações de ${pocket.name}`}
              to={`/accounts/${pocket.id}`}
            >
              <ArrowUpRight size={17} />
            </Link>
          </div>
        </article>
      ))}
      <Modal
        open={!!editor}
        onOpenChange={(open) => !open && setEditor(undefined)}
        title={editor === 'new' ? 'Novo cofrinho' : 'Ajustar saldo do cofrinho'}
      >
        {editor && (
          <PocketForm
            key={editor === 'new' ? editor : editor.id}
            pocket={editor === 'new' ? undefined : editor}
            onSave={async (value) => {
              if (editor === 'new')
                await write(`/accounts/${account.id}/pockets`, { name: value.name });
              else
                await write(
                  `/accounts/${editor.id}/pocket-balance`,
                  { amount: parseMoney(value.amount), date: value.date },
                  editor.version,
                  'PUT',
                );
              setEditor(undefined);
            }}
          />
        )}
      </Modal>
    </section>
  );
}

function PocketForm({
  pocket,
  onSave,
}: {
  pocket?: Account;
  onSave: (value: { name: string; amount: string; date: string }) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState(
    pocket ? (pocket.balance / 100).toFixed(2).replace('.', ',') : '',
  );
  const [date, setDate] = useState(dateToday);
  return (
    <FinanceForm
      label={pocket ? 'Salvar saldo' : 'Criar cofrinho'}
      onSubmit={() => onSave({ name, amount, date })}
    >
      {pocket ? (
        <>
          <p className="field-help">
            Informe o saldo de fechamento mostrado pelo banco nessa data.
          </p>
          <label>
            Saldo no banco (R$)
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <label>
            Data de referência
            <input
              required
              type="date"
              max={dateToday()}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
        </>
      ) : (
        <label>
          Nome do cofrinho
          <input
            required
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      )}
    </FinanceForm>
  );
}

function LinkedCards({ account }: { account: Account }) {
  const query = useQuery({ queryKey: ['cards'], queryFn: () => request<CardsSummary>('/cards') });
  const { visible } = useFinancialVisibility();
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  const cards = query.data.cards.filter(
    (card) => !card.archived && card.paymentAccountId === account.id,
  );
  return (
    <section className="account-pockets">
      <header className="account-pocket-heading">
        <h2>Cartões vinculados</h2>
        <Link className="text-button" to="/cards">
          Gerenciar cartões <ArrowUpRight size={15} />
        </Link>
      </header>
      {!cards.length && (
        <EmptyState icon={<CreditCard size={20} />} title="Nenhum cartão vinculado">
          Escolha esta conta como pagadora ao cadastrar ou editar um cartão.
        </EmptyState>
      )}
      {cards.map((card) => {
        const month = query.data.today.slice(0, 7);
        const bill = card.bills?.find((item) => item.month === month);
        return (
          <Link className="panel account-pocket-row" key={card.id} to={`/cards?card=${card.id}`}>
            <div className="account-pocket-identity">
              <CreditCard size={20} />
              <div>
                <h3>{card.name}</h3>
                <small>
                  Fecha dia {card.closingDay} · Vence dia {card.dueDay}
                </small>
              </div>
            </div>
            <span>
              Fatura do mês <strong>{visible ? money(bill?.total ?? 0) : '••••••'}</strong>
            </span>
            <ArrowUpRight size={17} />
          </Link>
        );
      })}
    </section>
  );
}
