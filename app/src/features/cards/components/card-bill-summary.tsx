import type { ReactNode } from 'react';
import type { CardBill } from '../../../shared/api/resources';
import { money } from '../../../shared/formatting/money';
import { useFinancialVisibility } from '../../../shared/privacy/financial-visibility';
import { HelpTip } from '../../../shared/ui/tooltip';

const states = { open: 'Em aberto', closed: 'Fechada', overdue: 'Vencida', paid: 'Sem pendência' };

export function CardBillState({ bill, compact }: { bill: CardBill; compact?: boolean }) {
  return (
    <span
      className={
        compact
          ? bill.state === 'overdue'
            ? 'negative'
            : undefined
          : `bill-state state-${bill.state}`
      }
    >
      {states[bill.state]}
    </span>
  );
}

export function CardBillSummary({
  bill,
  totalAction,
  availableLimit,
  compact = false,
}: {
  bill?: CardBill;
  totalAction?: ReactNode;
  availableLimit?: number;
  compact?: boolean;
}) {
  const { visible } = useFinancialVisibility();
  const display = (amount: number) => (visible ? money(amount) : '••••••');
  return (
    <dl className={compact ? undefined : 'card-bill-stats'} aria-label="Resumo da fatura">
      {bill && (
        <>
          <div>
            <dt>
              <span>{compact ? 'Fatura do mês' : 'Total da fatura'}</span>
              {totalAction}
            </dt>
            <dd>{display(bill.total)}</dd>
          </div>
          {!compact && (
            <>
              <div>
                <dt>Pagamentos</dt>
                <dd>{display(bill.paid)}</dd>
              </div>
              <div>
                <dt>
                  <span>Créditos aplicados</span>
                  <HelpTip
                    label="Créditos aplicados na fatura"
                    text="Créditos de devoluções ou de outras faturas podem abater esta cobrança. O valor aplicado já está considerado no saldo a pagar."
                  />
                </dt>
                <dd>{display(bill.creditApplied)}</dd>
              </div>
            </>
          )}
          <div>
            <dt>A pagar</dt>
            <dd
              className={
                bill.remaining > 0 && (!compact || bill.state === 'overdue')
                  ? 'negative'
                  : undefined
              }
            >
              {display(bill.remaining)}
            </dd>
          </div>
        </>
      )}
      {availableLimit !== undefined && (
        <div>
          <dt>Limite disponível</dt>
          <dd>{display(availableLimit)}</dd>
        </div>
      )}
    </dl>
  );
}
