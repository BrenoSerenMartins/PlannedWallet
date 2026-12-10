import { useFinancialVisibility } from '../../../shared/privacy/financial-visibility';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import type { Account } from '../../../shared/api/resources';
import { money } from '../../../shared/formatting/money';
import { ActionMenu } from '../../../shared/ui/action-menu';
import { accountOptionIcons } from '../../../shared/branding/account-icons';
import { Tooltip } from '../../../shared/ui/tooltip';
import { BalanceReference } from '../../../shared/ui/balance-reference';

export function AccountRecord({
  account: a,
  updating,
  updateDisabled,
  onUpdate,
  onHistory,
  onHistoryIntent,
  onCorrect,
  onEdit,
}: {
  account: Account;
  updating: boolean;
  updateDisabled: boolean;
  onUpdate: () => void;
  onHistory: () => void;
  onHistoryIntent: () => void;
  onCorrect: () => void;
  onEdit: () => void;
}) {
  const { visible } = useFinancialVisibility();
  const product =
    a.type === 'benefit_food'
      ? 'Vale-alimentação'
      : a.type === 'benefit_meal'
        ? 'Vale-refeição'
        : a.type === 'reserve'
          ? 'Reserva'
          : 'Conta pessoal';
  return (
    <article className="panel account-record">
      <div className="account-record-main">
        <span className="bank-icon large" aria-hidden="true">
          <img src={accountOptionIcons([a])[a.id]} alt="" width={24} height={24} />
        </span>
        <div className="account-record-identity">
          <h2>
            <Link to={`/accounts/${a.id}`}>{a.name}</Link>
          </h2>
          <p>
            {a.institution === 'mercado_pago'
              ? 'Mercado Pago'
              : a.institution === 'alelo'
                ? 'Alelo'
                : a.institution === 'banco_do_brasil'
                  ? 'Banco do Brasil'
                  : a.institution}{' '}
            · {product}
          </p>
          {a.balanceBasis?.reviewRequired ? (
            <small className="warning-text">Conferência de saldo pendente</small>
          ) : (
            a.balanceBasis?.kind === 'unknown' && (
              <small>Histórico parcial · saldo ainda não conferido</small>
            )
          )}
        </div>
        <div className="account-record-value">
          <span>Saldo registrado</span>
          <strong>{visible ? money(a.balance) : '••••••'}</strong>
        </div>
        <ActionMenu label={`Ações da conta ${a.name}`}>
          <button type="button" onClick={onEdit}>
            Editar conta
          </button>
          <button type="button" onClick={onCorrect}>
            Corrigir saldo
          </button>
        </ActionMenu>
      </div>
      <div className="account-record-actions">
        <details className="account-reference-actions">
          <summary>Referência e histórico</summary>
          <div>
            <BalanceReference account={a} />
            <button
              className="text-button"
              onClick={onHistory}
              onPointerEnter={onHistoryIntent}
              onFocus={onHistoryIntent}
            >
              Histórico de saldo
            </button>
            {a.institution === 'mercado_pago' && (
              <button className="text-button" disabled={updateDisabled} onClick={onUpdate}>
                {updating ? 'Conferindo…' : 'Atualizar por extratos'}
              </button>
            )}
          </div>
        </details>
        <Tooltip text="Ver movimentações">
          <Link
            className="icon-button account-movements-link"
            aria-label="Ver movimentações"
            to={`/accounts/${a.id}`}
          >
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </Tooltip>
      </div>
    </article>
  );
}
