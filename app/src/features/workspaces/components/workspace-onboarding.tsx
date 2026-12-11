import { ArrowRight, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { jsonBody, request } from '../../../shared/api/client';
import type { Workspace } from '../../../shared/api/resources';
import { ToggleField } from '../../../shared/ui/controls/toggle-field';
import { Button, Modal } from '../../../shared/ui/primitives';
import './workspace-onboarding.css';

export function WorkspaceOnboarding({
  workspace,
  onComplete,
  onStart,
}: {
  workspace: Workspace;
  onComplete: (workspace: Workspace, outcome?: 'skipped') => void;
  onStart: () => void;
}) {
  const [privacy, setPrivacy] = useState(false);
  const [name, setName] = useState(workspace.name);
  const [encrypted, setEncrypted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function finish(skip: boolean) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const completed = await request<Workspace>(`/workspaces/${workspace.id}/onboarding`, {
        method: 'POST',
        body: jsonBody(skip ? { tourOutcome: 'skipped' } : { name: name.trim(), encrypted }),
      });
      onComplete(completed, skip ? 'skipped' : undefined);
      if (!skip) onStart();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar a configuração.');
    } finally {
      setBusy(false);
    }
  }

  function advance(event: FormEvent) {
    event.preventDefault();
    if (privacy) void finish(false);
    else setPrivacy(true);
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && void finish(true)}
      title="Bem-vindo ao PlannedWallet"
    >
      <form className="form-stack workspace-onboarding" onSubmit={advance}>
        <h3>{privacy ? 'Privacidade' : 'Seu espaço'}</h3>
        {privacy ? (
          <>
            <ToggleField checked={encrypted} onChange={setEncrypted}>
              <span className="workspace-onboarding-control">
                <ShieldCheck size={18} aria-hidden="true" /> Criptografar dados financeiros
              </span>
            </ToggleField>
            <p>
              A criptografia protege os dados armazenados. Você pode mudar essa escolha em Ajustes →
              Dados.
            </p>
          </>
        ) : (
          <label>
            Nome do espaço
            <input
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="workspace-onboarding-actions">
          <Button
            type="button"
            className="secondary compact"
            disabled={busy}
            onClick={() => void finish(true)}
          >
            Pular todo o tour
          </Button>
          {privacy && (
            <Button
              type="button"
              className="secondary compact"
              disabled={busy}
              onClick={() => setPrivacy(false)}
            >
              Voltar
            </Button>
          )}
          <Button className="compact" disabled={busy || !name.trim()}>
            {privacy ? 'Começar tour' : 'Continuar'} <ArrowRight size={16} aria-hidden="true" />
          </Button>
        </div>
      </form>
    </Modal>
  );
}
