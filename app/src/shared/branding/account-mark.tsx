import { Landmark, PiggyBank, Utensils } from 'lucide-react';
import mercadoPagoSymbol from './mercado-pago-symbol.webp';
import { issuerLogos } from './account-icons';
import './account-mark.css';

const initials: Record<string, string> = {
  banco_do_brasil: 'BB',
  c6: 'C6',
  alelo: 'A',
};

export function AccountMark({ account }: { account: { institution: string; type: string } }) {
  const mark = account.type === 'reserve' ? undefined : initials[account.institution];
  const artwork =
    !mark && account.type !== 'reserve'
      ? account.institution === 'mercado_pago'
        ? mercadoPagoSymbol
        : issuerLogos[account.institution]
      : undefined;
  const Icon =
    account.type === 'reserve'
      ? PiggyBank
      : account.type.startsWith('benefit_')
        ? Utensils
        : Landmark;
  return (
    <span
      className="account-mark"
      data-institution={account.institution}
      data-type={account.type}
      aria-hidden="true"
    >
      {mark ? <span>{mark}</span> : artwork ? <img src={artwork} alt="" /> : <Icon size={19} />}
    </span>
  );
}
