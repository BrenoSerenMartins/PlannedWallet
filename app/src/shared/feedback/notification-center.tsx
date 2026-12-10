import { FinancialAlerts, useFinancialAlerts } from './financial-alerts';
import { Tooltip } from '../ui/tooltip';
import { useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { EmptyState, Modal } from '../ui/primitives';
import { noticeIcons, useNotifications } from './notification-provider';

export function NotificationCenter() {
  const { items, readAll, clear, error } = useNotifications();
  const [open, setOpen] = useState(false);
  const financial = useFinancialAlerts();
  const [markingWorkspace, setMarkingWorkspace] = useState<string | null>();
  const marking = markingWorkspace !== undefined && markingWorkspace === financial.workspace;
  async function markAllRead() {
    const workspace = financial.workspace;
    setMarkingWorkspace(workspace);
    try {
      if (financial.data?.items.some((alert) => !alert.readAt)) await financial.readAll();
      readAll();
    } catch {
      error('Não foi possível marcar todas as notificações como lidas.');
    } finally {
      setMarkingWorkspace((current) => (current === workspace ? undefined : current));
    }
  }
  const unread =
    items.filter((n) => !n.read).length +
    (financial.data?.items?.filter((a) => !a.readAt).length ?? 0);
  return (
    <>
      <Tooltip text="Abrir notificações">
        <button
          type="button"
          className="icon-button notification-trigger"
          aria-label="Abrir notificações"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <Bell size={19} />
          {unread > 0 && (
            <span className="notification-count" aria-label={`${unread} avisos recentes`}>
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
      </Tooltip>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Notificações"
        description="Alertas e avisos deste espaço."
      >
        {(unread > 0 || marking) && (
          <div className="notification-history-tools notification-bulk">
            <button
              className="text-button"
              disabled={marking}
              aria-busy={marking}
              onClick={() => void markAllRead()}
            >
              <CheckCheck size={16} aria-hidden="true" />
              {marking ? 'Marcando…' : 'Marcar todas como lidas'}
            </button>
          </div>
        )}
        {!items.length && financial.data?.items.length === 0 && !financial.isError && (
          <EmptyState
            icon={<Bell size={20} aria-hidden="true" />}
            title="Nenhuma notificação"
            compact
          />
        )}
        <FinancialAlerts query={financial} onClose={() => setOpen(false)} />
        {!!items.length && (
          <>
            <div className="notification-history-tools">
              <h3>Avisos recentes</h3>
              <button className="text-button" onClick={clear}>
                Limpar notificações
              </button>
            </div>
            <ol className="notification-history">
              {[...items].reverse().map((item) => {
                const Icon = noticeIcons[item.tone];
                return (
                  <li key={item.id} className={`notice-${item.tone}`}>
                    <Icon size={18} aria-hidden="true" />
                    <div>
                      {item.title && <strong>{item.title}</strong>}
                      <p>{item.message}</p>
                      {item.action && (
                        <button
                          className="text-button"
                          onClick={() => {
                            setOpen(false);
                            item.action!.run();
                          }}
                        >
                          {item.action.label}
                        </button>
                      )}
                      <time dateTime={new Date(item.createdAt).toISOString()}>
                        {new Intl.DateTimeFormat('pt-BR', {
                          hour: '2-digit',
                          minute: '2-digit',
                        }).format(item.createdAt)}
                      </time>
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </Modal>
    </>
  );
}
