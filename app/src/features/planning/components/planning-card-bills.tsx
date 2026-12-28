import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import type { MonthlyPlan } from '../../../shared/api/resources';
import { money, shortDate } from '../../../shared/formatting/money';

export function PlanningCardBills({ plan }: { plan: MonthlyPlan }) {
  const bills = (plan.cardBills ?? []).filter((b) => b.included || b.paid > 0);
  if (!bills.length) return null;
  return (
    <div
      className="planning-future-commitments bento-soft-card"
      aria-label="Compromissos de cartão"
    >
      <div className="planning-future-commitments-heading">
        <h3>Compromissos previstos</h3>
        <span>
          {bills.length} {bills.length === 1 ? 'fatura' : 'faturas'}
        </span>
      </div>
      <ul>
        {bills.map((bill) => (
          <li key={`${bill.accountId}:${bill.billMonth}`}>
            <div>
              <strong>{bill.name}</strong>
              <small>
                Vence {shortDate(bill.dueDate)}
                {bill.paid > 0 && bill.included ? ' · Pago ' + money(bill.paid) : ''}
              </small>
            </div>
            <strong>{bill.included ? money(bill.remaining) : 'Pago ' + money(bill.paid)}</strong>
            <Link
              className="text-button planning-bill-link"
              to={`/cards?card=${bill.cardId}&month=${bill.billMonth}${bill.included && bill.remaining > 0 ? '&action=pay' : ''}`}
            >
              Ver <ArrowRight size={13} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
