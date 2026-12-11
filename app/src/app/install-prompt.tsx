import { useEffect, useState } from 'react';
import { Button, Modal } from '../shared/ui/primitives';

const reminderKey = 'plannedwallet:install-reminder-after';
const reminderInterval = 7 * 24 * 60 * 60 * 1000;

interface InstallEvent extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function mobilePlatform() {
  if (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
    return 'ios';
  if (/Android/i.test(navigator.userAgent)) return 'android';
  return null;
}

export function useInstallPrompt() {
  const platform = mobilePlatform();
  const [event, setEvent] = useState<InstallEvent | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [installed, setInstalled] = useState(
    () =>
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
  );
  const [nextReminder] = useState(() => {
    try {
      return Number(localStorage.getItem(reminderKey)) || 0;
    } catch {
      return 0;
    }
  });

  useEffect(() => {
    if (!platform) return;
    const capture = (event: Event) => {
      event.preventDefault();
      setEvent(event as InstallEvent);
    };
    const confirm = () => setInstalled(true);
    window.addEventListener('beforeinstallprompt', capture);
    window.addEventListener('appinstalled', confirm);
    return () => {
      window.removeEventListener('beforeinstallprompt', capture);
      window.removeEventListener('appinstalled', confirm);
    };
  }, [platform]);

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(reminderKey, String(Date.now() + reminderInterval));
    } catch {
      // Keep the dismissal in memory when storage is unavailable.
    }
  }

  const showInstall = !!platform && !installed && !dismissed && Date.now() >= nextReminder;
  const installPrompt = showInstall && (
    <Modal
      open
      title="Instalar o PlannedWallet"
      description="Abra suas finanças direto pela tela inicial do celular."
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <div className="form-stack">
        {!event && (
          <p className="field-help">
            {platform === 'ios'
              ? 'No Safari, toque em Compartilhar e em Adicionar à Tela de Início.'
              : 'No menu do navegador, toque em Adicionar à tela inicial ou Instalar app.'}
          </p>
        )}
        <div className="inline-actions">
          <Button type="button" className="secondary" onClick={dismiss}>
            Agora não
          </Button>
          {event && (
            <Button
              type="button"
              onClick={async () => {
                setEvent(null);
                try {
                  if ((await event.prompt()).outcome === 'accepted') setInstalled(true);
                  dismiss();
                } catch {
                  // The dialog still offers browser-specific installation steps.
                }
              }}
            >
              Instalar app
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
  return { showInstall, installPrompt };
}
