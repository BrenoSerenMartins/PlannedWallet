import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiError, request, uploadForm } from '../../../shared/api/client';
import { getRequestWorkspace } from '../../../shared/api/workspace-selection';
import {
  sourceForm,
  type AutomaticImportRow,
  type DetectedImport,
} from '../services/automatic-import-batch';

export function useAutomaticImportBatch(onComplete: () => void) {
  const selectedWorkspace = getRequestWorkspace();
  const client = useQueryClient();
  const preferenceKey = ['import-preferences', selectedWorkspace];
  const preference = useQuery({
    queryKey: preferenceKey,
    queryFn: () => request<{ automatic: boolean }>('/imports/preferences'),
    enabled: !!selectedWorkspace,
  });
  const automatic = preference.data?.automatic ?? false;
  const [savingPreference, setSavingPreference] = useState(false);
  async function changeAutomatic(value: boolean) {
    setSavingPreference(true);
    try {
      const saved = await request<{ automatic: boolean }>('/imports/preferences', {
        method: 'PUT',
        body: JSON.stringify({ automatic: value }),
      });
      await client.cancelQueries({ queryKey: preferenceKey, exact: true });
      client.setQueryData(preferenceKey, saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar a preferência.');
    } finally {
      setSavingPreference(false);
    }
  }
  const [rows, setRows] = useState<AutomaticImportRow[]>([]);
  const [sending, setSending] = useState<{ name: string; percent: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const mounted = useRef(true);
  const workspace = useRef<string | null>(null);
  const failedFiles = useRef(new Map<string, File>());
  const password = useRef('');
  const cpfSecret = useRef('');
  const stopped = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopped.current = true;
      password.current = '';
      cpfSecret.current = '';
    };
  }, []);
  const active = () => {
    if (!mounted.current || stopped.current || getRequestWorkspace() !== workspace.current)
      throw new Error('Processamento interrompido; o espaço mudou ou o lote foi pausado.');
  };
  function stop() {
    stopped.current = true;
    password.current = '';
    cpfSecret.current = '';
  }
  async function analyze(files: File[], secret: string, cpf = '') {
    if (running.current) return;
    setError('');
    if (files.length > 20 || files.reduce((sum, file) => sum + file.size, 0) > 100 * 1024 * 1024) {
      setError('Selecione até 20 arquivos e 100 MB por lote.');
      return;
    }
    workspace.current = getRequestWorkspace();
    password.current = secret;
    cpfSecret.current = cpf;
    stopped.current = false;
    running.current = true;
    setBusy(true);
    const queue: AutomaticImportRow[] = files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      status: 'queued',
    }));
    const seen = new Set<string>();
    const submitted: { id: string; row: AutomaticImportRow }[] = [];
    setRows([...queue]);
    for (const row of queue) {
      try {
        active();
        row.status = 'analyzing';
        setRows([...queue]);
        if (!row.file.size || row.file.size > 10 * 1024 * 1024)
          throw new Error('Cada arquivo deve ter conteúdo e até 10 MB.');
        const fingerprint = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', await row.file.arrayBuffer())),
        )
          .map((value) => value.toString(16).padStart(2, '0'))
          .join('');
        active();
        if (seen.has(fingerprint)) {
          row.status = 'duplicate';
          row.message = 'Arquivo repetido no lote.';
          continue;
        }
        seen.add(fingerprint);
        setSending({ name: row.file.name, percent: 0 });
        const updateUpload = (percent: number) => {
          if (mounted.current && getRequestWorkspace() === workspace.current) {
            setSending({ name: row.file.name, percent });
          }
        };
        const { id } = await uploadForm<{ id: string }>(
          '/imports/jobs',
          sourceForm(row.file, secret, cpf),
          updateUpload,
          () => updateUpload(100),
        );
        row.jobId = id;
        submitted.push({ id, row });
      } catch (cause) {
        if (cause instanceof ApiError && cause.importFailureId) {
          failedFiles.current.set(cause.importFailureId, row.file);
        }
        row.status = 'error';
        row.message =
          cause instanceof Error ? cause.message : 'Não foi possível analisar o arquivo.';
      } finally {
        if (mounted.current && getRequestWorkspace() === workspace.current) {
          setSending(null);
          setRows([...queue]);
        }
      }
      if (stopped.current || !mounted.current || getRequestWorkspace() !== workspace.current) break;
    }
    while (
      submitted.length &&
      mounted.current &&
      !stopped.current &&
      getRequestWorkspace() === workspace.current
    ) {
      const pending = submitted.splice(0);
      for (const { id, row } of pending) {
        try {
          active();
          const job = await request<{
            status: string;
            detected?: DetectedImport;
            reason?: string;
            reviewUrl?: string;
          }>(`/imports/jobs/${id}`);
          active();
          if (job.status === 'failed') {
            failedFiles.current.set(id, row.file);
            row.status = 'error';
            row.message = job.reason ?? 'Não foi possível processar o arquivo.';
          } else if (job.status === 'review' || job.status === 'completed') {
            row.detected = job.detected;
            row.reviewUrl = job.reviewUrl;
            row.status = job.status === 'completed' ? 'imported' : 'review';
            row.message =
              job.status === 'review'
                ? (job.reason ??
                  (!job.reviewUrl ? 'Escolha o destino e confira o arquivo.' : undefined))
                : undefined;
          } else {
            row.status = job.status === 'queued' ? 'queued' : 'analyzing';
            submitted.push({ id, row });
          }
        } catch (cause) {
          row.status = 'error';
          row.message = cause instanceof Error ? cause.message : 'Consulte o status no Histórico.';
        }
      }
      if (mounted.current && getRequestWorkspace() === workspace.current) setRows([...queue]);
      if (submitted.length) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    running.current = false;
    if (mounted.current) {
      setBusy(false);
      if (getRequestWorkspace() === workspace.current) onComplete();
    }
  }
  return {
    rows,
    sending,
    busy: busy || savingPreference,
    error,
    analyze,
    automatic,
    changeAutomatic,
    stop,
    forgetJob: (id: string) => {
      failedFiles.current.delete(id);
      setRows((current) => current.filter((row) => row.jobId !== id));
    },
    failedFile: (id: string) => failedFiles.current.get(id),
    reviewCredentials: () => ({ password: password.current, cpf: cpfSecret.current }),
  };
}
