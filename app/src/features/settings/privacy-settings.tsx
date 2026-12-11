import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { jsonBody, request } from '../../shared/api/client';
import { ToggleField } from '../../shared/ui/controls/toggle-field';
import { FinanceForm } from '../../shared/ui/finance-forms';
import { Button, ErrorState, Loading, Modal } from '../../shared/ui/primitives';

type PrivacyConfiguration = {
  encrypted: boolean;
  job: { status: 'queued' | 'running' | 'completed' | 'failed'; converted: string } | null;
};

export function PrivacySettings({ workspaceId }: { workspaceId: string }) {
  const path = `/workspaces/${workspaceId}/privacy`;
  const query = useQuery({
    queryKey: ['workspace-privacy', workspaceId],
    queryFn: () => request<PrivacyConfiguration>(path),
    refetchInterval: ({ state }) =>
      ['queued', 'running'].includes(state.data?.job?.status ?? '') ? 3000 : false,
  });
  const [target, setTarget] = useState<boolean | null>(null);
  const running = query.data?.job?.status === 'running' || query.data?.job?.status === 'queued';

  return (
    <section className="panel settings-panel">
      <h2>Privacidade do espaço</h2>
      <p>
        A criptografia protege dados financeiros armazenados. O servidor pode lê-los para importar
        arquivos e calcular saldos.
      </p>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : (
        <div className="settings-info">
          <ToggleField
            checked={query.data.encrypted}
            disabled={running || !navigator.onLine}
            onChange={setTarget}
          >
            Criptografar dados financeiros
          </ToggleField>
          {running && (
            <p role="status">
              Convertendo os dados em segundo plano. Você pode continuar usando o app.
            </p>
          )}
          {query.data.job?.status === 'failed' && (
            <div className="inline-actions">
              <p role="alert">A conversão foi interrompida.</p>
              <Button
                className="secondary compact"
                disabled={!navigator.onLine}
                onClick={() => setTarget(query.data.encrypted)}
              >
                Retomar conversão
              </Button>
            </div>
          )}
        </div>
      )}
      <Modal
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title={target ? 'Ativar criptografia' : 'Desativar criptografia'}
      >
        {target !== null && (
          <FinanceForm
            label="Confirmar"
            onSubmit={async () => {
              await request(path, { method: 'PUT', body: jsonBody({ encrypted: target }) });
              await query.refetch();
              setTarget(null);
            }}
          >
            <p>
              A conversão roda em segundo plano. O tempo depende do volume de dados e os
              carregamentos podem ficar mais lentos durante o processo.
            </p>
          </FinanceForm>
        )}
      </Modal>
    </section>
  );
}
