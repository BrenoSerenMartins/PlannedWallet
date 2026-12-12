import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, CreditCard, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { request } from '../../../shared/api/client';
import type { Account, CardsSummary } from '../../../shared/api/resources';
import { useFinanceWrite } from '../../../shared/api/use-finance-write';
import { shortDate } from '../../../shared/formatting/money';
import { Button, EmptyState, ErrorState, Loading, Modal } from '../../../shared/ui/primitives';
import { CardBillState, CardBillSummary } from '../../cards/components/card-bill-summary';
import { CardForm } from '../../cards/components/card-forms';

export function LinkedCards({ account }: { account: Account }) {
  const query = useQuery({ queryKey: ['cards'], queryFn: () => request<CardsSummary>('/cards') });
  const write = useFinanceWrite();
  const [creating, setCreating] = useState(false);
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  const month = query.data.today.slice(0, 7);
  const cards = query.data.cards.filter(
    (card) => !card.archived && card.paymentAccountId === account.id,
  );
  return (
    <section className="account-pockets">
      <header className="account-pocket-heading">
        <h2>Cartões vinculados</h2>
        {!account.archived && (
          <Button className="secondary compact" onClick={() => setCreating(true)}>
            <Plus size={16} /> Novo cartão
          </Button>
        )}
      </header>
      {!cards.length && (
        <EmptyState icon={<CreditCard size={20} />} title="Nenhum cartão vinculado">
          Cartões que usam esta conta para pagar faturas aparecem aqui.
        </EmptyState>
      )}
      <div className="account-linked-cards">
        {cards.map((card) => {
          const bill = card.bills.find((item) => item.month === month);
          return (
            <article className="panel account-linked-card" key={card.id}>
              <header>
                <div className="account-pocket-identity">
                  <CreditCard size={20} aria-hidden="true" />
                  <h3>{card.name}</h3>
                </div>
                <Link
                  className="icon-button"
                  aria-label={`Abrir ${card.name} em Cartões`}
                  title="Abrir em Cartões"
                  to={`/cards?card=${card.id}&month=${month}`}
                >
                  <ArrowUpRight size={17} />
                </Link>
              </header>
              <div className="account-linked-card-caption">
                {bill ? (
                  <>
                    <span>Vencimento em {shortDate(bill.dueDate)}</span>
                    <CardBillState bill={bill} compact />
                  </>
                ) : (
                  <span>Sem fatura neste mês</span>
                )}
              </div>
              <CardBillSummary bill={bill} availableLimit={card.availableLimit} compact />
            </article>
          );
        })}
      </div>
      <Modal open={creating} onOpenChange={setCreating} title="Novo cartão">
        {creating && (
          <CardForm linkedAccount={account} write={write} onSaved={() => setCreating(false)} />
        )}
      </Modal>
    </section>
  );
}
