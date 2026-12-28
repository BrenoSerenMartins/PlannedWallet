import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useNotifications } from '../../../shared/feedback/notification-provider';
import { ErrorState, Loading } from '../../../shared/ui/primitives';
import { useTransactionOptions } from '../use-transaction-options';
import { TransactionForm } from './transaction-form';

export default function QuickEntry({ close }: { close: () => void }) {
  const { accounts, categories } = useTransactionOptions();
  const notices = useNotifications();
  const client = useQueryClient();
  if (accounts.isError || categories.isError)
    return (
      <ErrorState
        error={accounts.error ?? categories.error}
        retry={() => {
          void accounts.refetch();
          void categories.refetch();
        }}
      />
    );
  if (!accounts.data || !categories.data) return <Loading />;
  if (!accounts.data.length)
    return (
      <div className="form-stack">
        <p>Adicione uma conta para registrar seu primeiro lançamento.</p>
        <Link className="button" to="/accounts" onClick={close}>
          Ir para contas
        </Link>
      </div>
    );
  return (
    <TransactionForm
      accounts={accounts.data}
      categories={categories.data}
      onSaved={() => {
        notices.success('Lançamento salvo.');
        close();
        void client.invalidateQueries();
      }}
    />
  );
}
