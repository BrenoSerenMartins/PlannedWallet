import { PageHeader } from '../../shared/ui/page-header';
import { SearchField } from '../../shared/ui/controls/search-field';
import { IconAction } from '../../shared/ui/icon-action';
import { Landmark as EmptyStateIcon } from 'lucide-react';
import { useNotifications } from '../../shared/feedback/notification-provider';
import { AccountRecord } from './components/account-record';
import { BalanceHistoryPanel, balanceHistoryQuery } from './components/balance-history-panel';
import { BalanceAdjustmentForm } from './components/balance-adjustment-form';
import { Select } from '../../shared/ui/controls/select';
import { AccountForm } from './components/account-form';
import { useSearchParams } from 'react-router-dom';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useAuth } from '../auth/auth-provider';
import { request } from '../../shared/api/client';
import type { Account, BalanceReferenceResult } from '../../shared/api/resources';
import { EmptyState, ErrorState, Loading, Modal } from '../../shared/ui/primitives';
export function AccountsPage() {
  const { session } = useAuth();
  const client = useQueryClient();
  const [referenceBusy, setReferenceBusy] = useState<string | null>(null);
  const {
    success: setReferenceMessage,
    warning: notifyWarning,
    info: notifyInfo,
    error: notifyError,
    dismiss: dismissNotice,
  } = useNotifications();
  async function updateReference(account: Account) {
    setReferenceBusy(account.id);
    dismissNotice(`balance-reference:${account.id}`);
    setReferenceMessage('');
    try {
      const result = await request<BalanceReferenceResult>(
        `/accounts/${account.id}/balance-reference`,
        { method: 'POST', headers: { 'If-Match': String(account.version) } },
      );
      const message =
        result.status === 'conflict'
          ? 'Existem referências do mesmo dia sem ordem comprovada. Confira a origem do saldo.'
          : result.status === 'manual_preserved'
            ? 'Sua conferência manual foi preservada porque o extrato não comprova um saldo posterior.'
            : result.status === 'unavailable'
              ? 'Ainda não há extrato confirmado com saldo válido para esta conta.'
              : 'Referência de saldo conferida com os extratos confirmados.';
      if (result.status === 'conflict')
        notifyWarning(message, { id: `balance-reference:${account.id}` });
      else if (result.status === 'unavailable' || result.status === 'manual_preserved')
        notifyInfo(message, { id: `balance-reference:${account.id}` });
      else setReferenceMessage(message);
      void client.invalidateQueries();
    } catch (error) {
      notifyError(error instanceof Error ? error.message : 'Não foi possível conferir o saldo.', {
        id: `balance-reference:${account.id}`,
      });
    } finally {
      setReferenceBusy(null);
    }
  }
  const [params, setParams] = useSearchParams();
  const requestedScope = params.get('scope');
  const scope =
    requestedScope && ['cash', 'benefits', 'reserve'].includes(requestedScope)
      ? requestedScope
      : 'all';
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [adjusting, setAdjusting] = useState<Account>();
  const [historyAccount, setHistoryAccount] = useState<Account>();
  const [editing, setEditing] = useState<Account>();
  const accounts = useQuery({
    queryKey: [session?.user.id, 'accounts'],
    queryFn: () => request<Account[]>('/accounts'),
  });
  const visibleAccounts = (accounts.data ?? []).filter(
    (a) =>
      (!a.parentAccountId || scope === 'reserve') &&
      a.name.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')) &&
      (scope === 'all' ||
        (scope === 'benefits'
          ? a.type.startsWith('benefit_')
          : scope === 'reserve'
            ? a.type === 'reserve'
            : !a.type.startsWith('benefit_') && a.type !== 'reserve')),
  );
  return (
    <div className="page-enter accounts-page">
      <PageHeader route title="Minhas contas" />
      <div className="account-directory-toolbar">
        <SearchField
          aria-label="Buscar contas"
          placeholder="Buscar…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <label className="account-type-filter">
          <span className="sr-only">Tipo de conta</span>
          <Select
            aria-label="Tipo de conta"
            value={scope}
            onChange={(event) =>
              setParams(event.target.value === 'all' ? {} : { scope: event.target.value })
            }
          >
            <option value="all">Todas as contas</option>
            <option value="cash">Dinheiro</option>
            <option value="benefits">Benefícios</option>
            <option value="reserve">Reservas</option>
          </Select>
        </label>
        <IconAction
          label="Adicionar conta"
          icon={<Plus size={18} />}
          onClick={() => {
            setEditing(undefined);
            setOpen(true);
          }}
          disabled={!navigator.onLine}
        />
      </div>

      {accounts.isPending ? (
        <Loading />
      ) : accounts.isError ? (
        <ErrorState error={accounts.error} retry={() => void accounts.refetch()} />
      ) : accounts.data.length ? (
        <div className="accounts-grid">
          <p className="account-list-caption">
            {visibleAccounts.length} {visibleAccounts.length === 1 ? 'conta' : 'contas'} neste
            filtro
          </p>
          {!visibleAccounts.length && (
            <EmptyState
              icon={<EmptyStateIcon size={28} strokeWidth={1.5} />}
              title="Nenhuma conta neste filtro"
            >
              Mude a busca ou o tipo de conta.
            </EmptyState>
          )}
          {visibleAccounts.map((a) => (
            <AccountRecord
              key={a.id}
              account={a}
              updating={referenceBusy === a.id}
              updateDisabled={referenceBusy !== null || !navigator.onLine}
              onUpdate={() => void updateReference(a)}
              onHistory={() => setHistoryAccount(a)}
              onHistoryIntent={() => void client.prefetchQuery(balanceHistoryQuery(a.id))}
              onCorrect={() => setAdjusting(a)}
              onEdit={() => {
                setEditing(a);
                setOpen(true);
              }}
            />
          ))}
        </div>
      ) : (
        <div className="panel">
          <EmptyState
            icon={<EmptyStateIcon size={28} strokeWidth={1.5} />}
            title="Dê um lugar para o seu dinheiro"
          >
            Adicione sua conta Mercado Pago ou Alelo para começar.
          </EmptyState>
        </div>
      )}
      <Modal
        open={!!historyAccount}
        onOpenChange={(value) => !value && setHistoryAccount(undefined)}
        title="Histórico de saldo"
        description="Acompanhe os ajustes manuais realizados no saldo base."
      >
        {historyAccount && (
          <BalanceHistoryPanel
            account={historyAccount}
            onChanged={() => {
              setHistoryAccount(undefined);
              void client.invalidateQueries();
            }}
          />
        )}
      </Modal>
      <Modal
        open={!!adjusting}
        onOpenChange={(value) => !value && setAdjusting(undefined)}
        title="Corrigir saldo atual"
      >
        {adjusting && (
          <BalanceAdjustmentForm
            key={adjusting.id}
            account={adjusting}
            onSaved={() => {
              setReferenceMessage('Saldo corrigido. O histórico foi preservado.');
              setAdjusting(undefined);
              void client.invalidateQueries();
            }}
          />
        )}
      </Modal>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={editing ? 'Editar conta' : 'Adicionar conta'}
      >
        <AccountForm
          key={editing?.id ?? 'new'}
          account={editing}
          onSaved={() => {
            setReferenceMessage('Conta salva.');
            setOpen(false);
            void client.invalidateQueries();
          }}
        />
      </Modal>
    </div>
  );
}
