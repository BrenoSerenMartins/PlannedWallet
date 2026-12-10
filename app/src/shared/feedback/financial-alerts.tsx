import { CheckboxField } from '../ui/controls/checkbox-field';
import { Bell, Check, ChevronDown, ChevronRight, Settings2, X } from 'lucide-react';
import { Tooltip } from '../ui/tooltip';
import { ToggleField } from '../ui/controls/toggle-field';
import { notifyBudgetOnDevice } from './device-notifications';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { jsonBody, request } from '../api/client';
import { getRequestWorkspace } from '../api/workspace-selection';
import { useFinanceWrite } from '../api/use-finance-write';
import { FinanceForm } from '../ui/finance-forms';
import { ErrorState } from '../ui/primitives';
import { useNotifications } from './notification-provider';
import type { components } from '../api/generated';
type Summary = components['schemas']['AlertsSummaryDto'];
type Preferences = components['schemas']['AlertPreferencesDto'];
function subscribe(fn: () => void) {
  window.addEventListener('plannedwallet:workspace-changed', fn);
  return () => window.removeEventListener('plannedwallet:workspace-changed', fn);
}
export function useFinancialAlerts() {
  const workspace = useSyncExternalStore(subscribe, getRequestWorkspace, () => null);
  const query = useQuery({
    queryKey: ['financial-alerts', workspace],
    queryFn: ({ signal }) => request<Summary>('/alerts/sync', { method: 'POST', signal }),
    enabled: !!workspace,
    staleTime: 60000,
    retry: false,
  });
  useEffect(() => {
    for (const alert of query.data?.items ?? []) {
      if (alert.kind === 'budget' && !alert.readAt) void notifyBudgetOnDevice(alert.id);
    }
  }, [query.data]);
  const client = useQueryClient();
  const notices = useNotifications();
  const queryKey = ['financial-alerts', workspace];
  const update = (transform: (items: Summary['items']) => Summary['items']) =>
    client.setQueryData<Summary>(queryKey, (current) =>
      current ? { ...current, items: transform(current.items) } : current,
    );
  async function action(id: string, kind: 'read' | 'dismiss') {
    void client.cancelQueries({ queryKey, exact: true });
    const previous = client.getQueryData<Summary>(queryKey)?.items.find((item) => item.id === id);
    const readAt = new Date().toISOString();
    const optimistic = (items: Summary['items']) =>
      kind === 'dismiss'
        ? items.filter((item) => item.id !== id)
        : items.map((item) => (item.id === id && !item.readAt ? { ...item, readAt } : item));
    update(optimistic);
    try {
      await request(`/alerts/${id}`, { method: 'PATCH', body: jsonBody({ action: kind }) });
      void client.cancelQueries({ queryKey, exact: true });
      update(optimistic);
    } catch {
      if (previous)
        update((items) => {
          if (kind === 'dismiss' && !items.some((item) => item.id === id)) {
            return [...items, previous].sort(
              (left, right) =>
                right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id),
            );
          }
          return items.map((item) =>
            item.id === id && item.readAt === readAt ? { ...item, readAt: previous.readAt } : item,
          );
        });
      void client.invalidateQueries({ queryKey, exact: true });
      notices.error(
        kind === 'read'
          ? 'Não foi possível marcar o aviso como lido.'
          : 'Não foi possível dispensar o alerta.',
      );
    }
  }
  async function readAll() {
    await request('/alerts/read-all', { method: 'PATCH' });
    void client.cancelQueries({ queryKey, exact: true });
    const readAt = new Date().toISOString();
    update((items) => items.map((item) => ({ ...item, readAt })));
    void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
  }
  return { ...query, action, readAll, workspace };
}
export function FinancialAlerts({
  query,
  onClose,
}: {
  query: ReturnType<typeof useFinancialAlerts>;
  onClose: () => void;
}) {
  if (!query.workspace) return null;
  return (
    <section className="persistent-alerts">
      {!query.data && query.isError ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : query.data ? (
        <>
          {!!query.data.items.length && (
            <>
              <h3>Alertas financeiros</h3>
              <ol className="notification-history financial-notification-list">
                {query.data.items.map((a) => (
                  <li key={a.id} data-unread={!a.readAt}>
                    <Bell size={18} aria-hidden="true" />
                    <div className="financial-notification-content">
                      <p>{a.title}</p>
                      <div className="financial-notification-actions">
                        <Link
                          className="text-button"
                          to={a.href}
                          onClick={() => {
                            if (!a.readAt) void query.action(a.id, 'read');
                            onClose();
                          }}
                        >
                          Ver detalhes <ChevronRight size={14} aria-hidden="true" />
                        </Link>
                        <div className="financial-notification-tools">
                          {!a.readAt && (
                            <Tooltip text="Marcar como lido">
                              <button
                                type="button"
                                className="icon-button"
                                aria-label="Marcar como lido"
                                onClick={() => void query.action(a.id, 'read')}
                              >
                                <Check size={17} aria-hidden="true" />
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip text="Dispensar alerta">
                            <button
                              type="button"
                              className="icon-button"
                              aria-label="Dispensar alerta"
                              onClick={() => void query.action(a.id, 'dismiss')}
                            >
                              <X size={17} aria-hidden="true" />
                            </button>
                          </Tooltip>
                        </div>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}
          <details className="notification-preferences">
            <summary>
              <Settings2 size={17} aria-hidden="true" />
              Preferências de alertas
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <AlertPreferences
              key={JSON.stringify(query.data.preferences)}
              initial={query.data.preferences}
            />
          </details>
        </>
      ) : (
        <p className="notification-sync" role="status">
          Buscando alertas…
        </p>
      )}
    </section>
  );
}
function AlertPreferences({ initial }: { initial: Preferences }) {
  const [p, setP] = useState(initial),
    write = useFinanceWrite();
  return (
    <FinanceForm
      label="Salvar preferências"
      onSubmit={async () => {
        await write('/alerts/preferences', p, undefined, 'PUT');
      }}
    >
      {(
        [
          ['bills', 'Faturas próximas ou vencidas'],
          ['negativeBalance', 'Previsão de saldo negativo'],
          ['goals', 'Metas com prazo ou cobertura insuficiente'],
        ] as const
      ).map(([key, label]) => (
        <CheckboxField
          key={key}
          checked={p[key]}
          onChange={(checked) => setP({ ...p, [key]: checked })}
        >
          {label}
        </CheckboxField>
      ))}
      <label>
        Avisar antes do vencimento (dias)
        <input
          type="number"
          min={0}
          max={30}
          value={p.dueDays}
          onChange={(e) => setP({ ...p, dueDays: Number(e.target.value) })}
        />
      </label>
      <ToggleField checked={p.budgets} onChange={(budgets) => setP({ ...p, budgets })}>
        Avisar ao atingir o limite do orçamento
      </ToggleField>
      <ToggleField
        checked={p.budgetEarly ?? false}
        onChange={(budgetEarly) =>
          setP({ ...p, budgetEarly, budgetPercent: p.budgetPercent === 100 ? 80 : p.budgetPercent })
        }
      >
        Avisar antes de atingir o limite
      </ToggleField>
      {p.budgetEarly && (
        <label>
          Avisar quando faltar (%)
          <input
            type="number"
            required
            min={1}
            max={99}
            value={100 - p.budgetPercent}
            onChange={(e) => setP({ ...p, budgetPercent: 100 - Number(e.target.value) })}
          />
        </label>
      )}
      <p className="field-help">
        Para receber avisos no celular, ative as notificações do dispositivo em{' '}
        <Link to="/settings">Ajustes → Aparência</Link>.
      </p>
    </FinanceForm>
  );
}
