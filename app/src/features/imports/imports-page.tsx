import { demoMode } from '../../shared/api/demo-mode';
import { CheckboxField } from '../../shared/ui/controls/checkbox-field';
import { useNotifications } from '../../shared/feedback/notification-provider';
import { needsPdfPassword } from '../../shared/api/pdf-password';
import {
  findDestinations,
  type AutomaticImportRow,
  type ImportDestination,
} from './services/automatic-import-batch';
import { AutomaticImportBatch } from './components/automatic-import-batch';
import { useAutomaticImportBatch } from './hooks/use-automatic-import-batch';
import {
  artworkIssuerLogos,
  issuerLogos,
  cardArtwork,
  cardArtworkIssuer,
  cardArtworksForIssuer,
  invoiceIssuers,
  suggestCardArtwork,
  type CardArtworkId,
} from '../cards/art/catalog';
import '../../shared/ui/card-invoice-preview.css';
import { FileText as EmptyStateIcon } from 'lucide-react';
import { Select } from '../../shared/ui/controls/select';
import { MonthPicker } from '../../shared/ui/controls/month-picker';
import { PageHeader } from '../../shared/ui/page-header';
import { ShieldCheck } from 'lucide-react';
import { ImportReview } from './components/import-review';
import { useEffect, useRef, useState } from 'react';
import { useStatementUploads } from './hooks/use-statement-uploads';
import { UploadResults } from './components/upload-results';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ChevronRight, CircleAlert, FileText, Upload } from 'lucide-react';
import { useAuth } from '../auth/auth-provider';
import { jsonBody, request } from '../../shared/api/client';
import type { Account, CardsSummary, ImportBatch } from '../../shared/api/resources';
import { Button, EmptyState, ErrorState, Loading, Modal } from '../../shared/ui/primitives';
import { FinanceForm } from '../../shared/ui/finance-forms';
import { money } from '../../shared/formatting/money';
const importJobLabels: Record<string, string> = {
  queued: 'Na fila',
  processing: 'Processando',
  completed: 'Concluído',
  review: 'Aguardando revisão',
  failed: 'Falha',
};
const importHistoryDate = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
});
const genericImportFailure = 'Não foi possível processar o arquivo.';
const monthLabel = (month: string) =>
  new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(
    new Date(`${month}-01T12:00:00`),
  );
export function ImportsPage() {
  const { importId } = useParams();
  const [searchParams] = useSearchParams();
  const queuedInvoice = searchParams.get('fatura');
  const { session } = useAuth();
  const navigate = useNavigate();
  const client = useQueryClient();
  const notices = useNotifications();
  const input = useRef<HTMLInputElement>(null);
  const automaticSelection = useRef(false);
  const batchPassword = useRef('');
  const batchCpf = useRef('');
  const pendingReviewJob = useRef<string | null>(null);
  const individualReview = useRef<HTMLElement>(null);
  const automaticBatch = useAutomaticImportBatch(() => {
    void client.invalidateQueries();
  });
  const [pdfPassword, setPdfPassword] = useState('');
  const [pdfCpf, setPdfCpf] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [detected, setDetected] = useState<
    | {
        kind: 'account_statement';
        institution: 'mercado_pago' | 'alelo' | 'banco_do_brasil' | 'c6';
        reportType: string;
        itemCount: number;
        sourceFormat: string;
      }
    | {
        kind: 'card_invoice';
        institution: keyof typeof invoiceIssuers | null;
        artwork?: CardArtworkId | null;
        summaryOnly: boolean;
        reportType: 'card_invoice';
        itemCount: number;
        sourceFormat: string;
        billMonth: string;
        dueDate?: string;
      }
    | null
  >(null);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [destination, setDestination] = useState('');
  const [newAccountName, setNewAccountName] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState('');
  const [saving, setSaving] = useState(false);
  const [billMonth, setBillMonth] = useState(new Date().toISOString().slice(0, 7));
  const [newCardName, setNewCardName] = useState('Meu cartão');
  const [manualArtwork, setManualArtwork] = useState<CardArtworkId | '' | undefined>();
  const newCardArtwork =
    manualArtwork ??
    (detected?.kind === 'card_invoice' ? detected.artwork : null) ??
    suggestCardArtwork(
      newCardName,
      detected?.kind === 'card_invoice' ? detected.institution : null,
    );
  const [closingDay, setClosingDay] = useState('10');
  const [dueDay, setDueDay] = useState('20');
  const [cardPreview, setCardPreview] = useState<{
    replacesInvoiceId?: string | null;
    id: string;
    cardId: string;
    status: string;
    version: number;
    billMonth: string;
    parsed: {
      total: number;
      dueDate?: string;
      summaryOnly?: boolean;
      balanceBreakdown?: { purchases: number; previousBalance: number; paymentsAndCredits: number };
      lines: Array<{
        date: string;
        description: string;
        amount: number;
        installmentNumber: number | null;
        installmentCount: number | null;
      }>;
      warnings: string[];
    };
    reconciliation: Array<{ confidence: string; purchaseId: string | null }>;
  } | null>(null);
  const [view, setView] = useState('upload');
  const [unlockJob, setUnlockJob] = useState<{
    id: string;
    fileName: string;
    canRetry: boolean;
  } | null>(null);
  const [unlockPassword, setUnlockPassword] = useState('');
  const promptedJobs = useRef(new Set<string>());
  const pendingPasswordRow = automaticBatch.rows.find(
    (row) =>
      row.jobId &&
      row.status === 'error' &&
      needsPdfPassword(row.message) &&
      !promptedJobs.current.has(row.jobId),
  );
  useEffect(() => {
    if (view !== 'upload' || automaticBatch.busy || unlockJob || !pendingPasswordRow?.jobId) return;
    promptedJobs.current.add(pendingPasswordRow.jobId);
    setUnlockJob({
      id: pendingPasswordRow.jobId,
      fileName: pendingPasswordRow.file.name,
      canRetry: true,
    });
  }, [automaticBatch.busy, pendingPasswordRow, unlockJob, view]);

  function closeUnlock() {
    setUnlockJob(null);
    setUnlockPassword('');
  }

  const [reviewRequest, setReviewRequest] = useState(0);
  useEffect(() => {
    if (!reviewRequest) return;
    individualReview.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    individualReview.current?.focus({ preventScroll: true });
  }, [reviewRequest]);
  async function linkPendingReview(kind: 'statement' | 'invoice', resourceId: string) {
    const id = pendingReviewJob.current;
    if (!id) return;
    try {
      await request(`/imports/jobs/${id}/review-link`, {
        method: 'POST',
        body: jsonBody({ kind, resourceId }),
      });
      pendingReviewJob.current = null;
      void client.invalidateQueries({ queryKey: [session?.user.id, 'import-jobs'] });
    } catch (cause) {
      notices.error(
        cause instanceof Error ? cause.message : 'Não foi possível atualizar o histórico.',
      );
    }
  }
  useEffect(() => {
    if (!queuedInvoice || !/^[a-f0-9-]{36}$/i.test(queuedInvoice)) return;
    let current = true;
    setView('upload');
    setDetectError('');
    setDetecting(true);
    void request<NonNullable<typeof cardPreview>>(`/cards/invoices/${queuedInvoice}`)
      .then((preview) => {
        if (!current) return;
        setReplaceConfirmed(false);
        setCardPreview(preview);
        setReviewRequest((count) => count + 1);
      })
      .catch((cause) => {
        if (current)
          setDetectError(
            cause instanceof Error ? cause.message : 'Não foi possível abrir a fatura.',
          );
      })
      .finally(() => {
        if (current) setDetecting(false);
      });
    return () => {
      current = false;
    };
  }, [queuedInvoice]);
  const uploads = useStatementUploads((rows) => {
    void client.invalidateQueries({ queryKey: [session?.user.id, 'imports'] });
    if (rows.length === 1 && rows[0].result) {
      const id = rows[0].result.id;
      void linkPendingReview('statement', id).then(() => navigate('/imports/' + id));
    }
  });
  const busy = uploads.busy || saving || automaticBatch.busy;
  const accounts = useQuery({
    queryKey: [session?.user.id, 'accounts'],
    queryFn: () => request<Account[]>('/accounts'),
  });
  const cardIssuer = detected?.kind === 'card_invoice' ? detected.institution : null;
  const cards = useQuery({
    queryKey: [session?.user.id, 'cards', 'import-destinations', cardIssuer],
    queryFn: async (): Promise<ImportDestination[]> => {
      if (detected?.kind === 'card_invoice' && cardIssuer) return findDestinations(detected);
      const summary = await request<CardsSummary>('/cards');
      return summary.cards.filter((card) => !card.archived).map(({ id, name }) => ({ id, name }));
    },
    enabled: detected?.kind === 'card_invoice',
  });
  const compatibleCards = cards.data ?? [];
  const cardDestination =
    destination === '__auto__'
      ? !cards.data
        ? ''
        : compatibleCards.length === 1 && cardIssuer
          ? compatibleCards[0].id
          : compatibleCards.length === 0
            ? '__new__'
            : ''
      : destination;
  const availableArtwork = cardArtworksForIssuer(cardIssuer);
  const history = useQuery({
    queryKey: [session?.user.id, 'imports'],
    queryFn: () =>
      request<{ id: string; fileName: string; status: string; createdAt: string }[]>('/imports'),
  });
  const jobs = useQuery({
    queryKey: [session?.user.id, 'import-jobs'],
    queryFn: () =>
      request<
        {
          id: string;
          fileName: string;
          reason: string | null;
          reviewUrl?: string;
          statementId?: string;
          canRetry?: boolean;
          status: string;
          createdAt: string;
        }[]
      >('/imports/jobs'),
    enabled: view === 'history' && !importId,
    refetchInterval: view === 'history' ? 3000 : false,
  });
  const failures = useQuery({
    queryKey: [session?.user.id, 'import-failures'],
    queryFn: () =>
      request<{ id: string; fileName: string; reason: string; createdAt: string }[]>(
        '/imports/failures',
      ),
    enabled: view === 'history' && !importId,
  });
  const trackedStatements = new Set(jobs.data?.map((job) => job.statementId));
  const standaloneHistory = history.data?.filter((item) => !trackedStatements.has(item.id)) ?? [];
  const batch = useQuery({
    queryKey: [session?.user.id, 'import', importId],
    queryFn: () => request<ImportBatch>(`/imports/${importId}`),
    enabled: !!importId,
  });
  const chooseStatement = async (
    file: File,
    known?: NonNullable<typeof detected>,
    destinationId?: string,
    retryWithCredentials = false,
  ) => {
    setSelectedFile(file);
    setCardPreview(null);
    setReplaceConfirmed(false);
    setDetected(null);
    setDetectError('');
    setDetecting(true);
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('billMonth', billMonth);
      if (retryWithCredentials) {
        if (pdfPassword) form.set('password', pdfPassword);
        if (pdfCpf) form.set('cpf', pdfCpf);
      } else if (!known) {
        setPdfPassword('');
        setPdfCpf('');
      }
      const result =
        known ??
        (await request<Exclude<NonNullable<typeof detected>, null>>('/imports/detect', {
          method: 'POST',
          body: form,
        }));
      setDetected(result);
      setManualArtwork(undefined);
      setBillMonth(result.kind === 'card_invoice' ? result.billMonth : billMonth);
      if (result.kind === 'account_statement') {
        const compatible = (accounts.data ?? []).filter(
          (item) =>
            !item.parentAccountId &&
            item.institution === result.institution &&
            (result.institution !== 'alelo' || item.type === 'benefit_food'),
        );
        setDestination(destinationId ?? compatible[0]?.id ?? '__new__');
        setNewAccountName(
          result.institution === 'alelo'
            ? 'Alelo Alimentação'
            : result.institution === 'banco_do_brasil'
              ? 'Banco do Brasil'
              : result.institution === 'c6'
                ? 'C6 Bank'
                : 'Mercado Pago',
        );
      } else {
        setDestination(destinationId ?? '__auto__');
        setNewCardName(result.institution ? invoiceIssuers[result.institution] : 'Meu cartão');
        if (result.dueDate) setDueDay(result.dueDate.slice(8, 10));
      }
    } catch (cause) {
      setDetectError(
        cause instanceof Error ? cause.message : 'Não foi possível identificar o extrato.',
      );
    } finally {
      setDetecting(false);
    }
  };
  const reviewIndividually = (row: AutomaticImportRow) => {
    pendingReviewJob.current = row.jobId ?? null;
    setView('upload');
    const credentials = automaticBatch.reviewCredentials();
    setPdfPassword(credentials.password);
    setPdfCpf(credentials.cpf);
    let known: NonNullable<typeof detected> | undefined;
    const source = row.detected;
    if (source?.kind === 'card_invoice')
      known = {
        kind: 'card_invoice',
        institution:
          source.institution && Object.hasOwn(invoiceIssuers, source.institution)
            ? (source.institution as keyof typeof invoiceIssuers)
            : null,
        reportType: 'card_invoice',
        summaryOnly: source.summaryOnly ?? false,
        artwork: source.artwork,
        itemCount: source.itemCount,
        sourceFormat: source.sourceFormat,
        billMonth: source.automaticMonth ?? source.billMonth ?? billMonth,
        dueDate: source.dueDate ?? undefined,
      };
    if (
      source?.kind === 'account_statement' &&
      ['mercado_pago', 'alelo', 'banco_do_brasil', 'c6'].includes(source.institution ?? '')
    )
      known = {
        kind: 'account_statement',
        institution: source.institution as 'mercado_pago' | 'alelo' | 'banco_do_brasil' | 'c6',
        reportType: 'account_statement',
        itemCount: source.itemCount,
        sourceFormat: source.sourceFormat,
      };
    if (known) void chooseStatement(row.file, known, row.destination?.id);
    else {
      setSelectedFile(row.file);
      setCardPreview(null);
      setDetected(null);
      setDetecting(false);
      setDetectError(row.message ?? 'Revise as credenciais e tente ler o arquivo novamente.');
    }
    setReviewRequest((request) => request + 1);
  };
  const continueStatement = async () => {
    if (!selectedFile || !detected || busy) return;
    setSaving(true);
    setDetectError('');
    try {
      if (detected.kind === 'card_invoice') {
        if (
          !cards.data ||
          !cardDestination ||
          (cardDestination !== '__new__' &&
            !compatibleCards.some((card) => card.id === cardDestination))
        )
          return;
        let cardId = cardDestination;
        if (cardDestination === '__new__') {
          const created = await request<{ id: string }>('/cards', {
            method: 'POST',
            headers: { 'Idempotency-Key': crypto.randomUUID() },
            body: jsonBody({
              name: newCardName.trim(),
              artwork: newCardArtwork || null,
              paymentAccountId: null,
              closingDay: Number(closingDay),
              dueDay: Number(dueDay),
              limit: 0,
            }),
          });
          cardId = created.id;
          setDestination(cardId);
          void client.invalidateQueries({ queryKey: [session?.user.id, 'cards'] });
        }
        const form = new FormData();
        form.set('billMonth', billMonth);
        if (pdfPassword) form.set('password', pdfPassword);
        if (pdfCpf) form.set('cpf', pdfCpf);
        form.set('file', selectedFile);
        const preview = await request<NonNullable<typeof cardPreview>>(
          `/cards/${cardId}/invoices/import`,
          {
            method: 'POST',
            body: form,
          },
        );
        setCardPreview(preview);
        await linkPendingReview('invoice', preview.id);
        setPdfPassword('');
      } else {
        let accountId = destination;
        if (destination === '__new__') {
          const created = await request<Account>('/accounts', {
            method: 'POST',
            body: jsonBody({
              name: newAccountName.trim(),
              institution: detected.institution,
              type: detected.institution === 'alelo' ? 'benefit_food' : 'checking',
              ...(detected.institution === 'alelo' ? { benefitCreditMonth: 'received' } : {}),
            }),
          });
          accountId = created.id;
          setDestination(accountId);
          void client.invalidateQueries({ queryKey: [session?.user.id, 'accounts'] });
        }
        await uploads.upload([selectedFile], accountId, { password: pdfPassword, cpf: pdfCpf });
      }
    } catch (cause) {
      setDetectError(cause instanceof Error ? cause.message : 'Não foi possível preparar a conta.');
    } finally {
      setPdfPassword('');
      setPdfCpf('');
      setSaving(false);
    }
  };

  return (
    <div className={`page-enter imports-page${importId ? ' imports-review-page' : ''}`}>
      <PageHeader
        route={!importId}
        title={importId ? 'Revisar importação' : 'Importar extratos e faturas'}
        description={
          importId
            ? (batch.data?.fileName ?? 'Confira os movimentos antes de concluir.')
            : undefined
        }
      >
        {importId && (
          <Link className="button secondary" to="/imports">
            <ArrowLeft size={16} />
            Importações
          </Link>
        )}
      </PageHeader>
      {importId && (
        <ol className="import-stepper" aria-label="Etapas da importação">
          {['Enviar arquivo', 'Revisar movimentos', 'Concluir'].map((label, index) => {
            const current = !importId
              ? 0
              : ['confirmed', 'history'].includes(batch.data?.status ?? '')
                ? 2
                : 1;
            return (
              <li
                key={label}
                aria-current={index === current ? 'step' : undefined}
                data-complete={index < current}
              >
                <span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                {label}
              </li>
            );
          })}
        </ol>
      )}
      {importId ? (
        batch.isPending ? (
          <Loading />
        ) : batch.isError && !batch.data ? (
          <ErrorState error={batch.error} retry={() => void batch.refetch()} />
        ) : (
          <>
            {batch.isError && (
              <div className="review-banner" role="status">
                <p>
                  Não foi possível atualizar o relatório. Os últimos dados carregados continuam
                  visíveis.
                </p>
                <Button className="secondary" onClick={() => void batch.refetch()}>
                  Atualizar relatório
                </Button>
              </div>
            )}
            <ImportReview
              key={batch.data!.id}
              batch={batch.data!}
              refresh={() => client.invalidateQueries()}
            />
          </>
        )
      ) : (
        <>
          <nav className="imports-view-tabs" aria-label="Seções de importação">
            {[
              ['upload', 'Enviar arquivos'],
              ['history', 'Histórico'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => setView(value)}
              >
                {label}
              </button>
            ))}
          </nav>
          <div hidden={view !== 'upload'} className="view-content">
            <AutomaticImportBatch
              batch={automaticBatch}
              onSelect={(password, cpf) => {
                if (demoMode) {
                  void import('../../app/tour/demo-api').then(({ createDemoStatement }) =>
                    automaticBatch.analyze([createDemoStatement()], ''),
                  );
                  return;
                }
                automaticSelection.current = true;
                batchPassword.current = password;
                batchCpf.current = cpf;
                input.current?.click();
              }}
              onReview={reviewIndividually}
              onUnlock={(row) => {
                if (row.jobId)
                  setUnlockJob({ id: row.jobId, fileName: row.file.name, canRetry: true });
              }}
            />
            <div className="import-grid">
              <section
                hidden={!selectedFile && !queuedInvoice}
                ref={individualReview}
                tabIndex={-1}
                aria-label="Revisão individual de importação"
                aria-busy={detecting || saving}
                className="panel upload-panel"
              >
                <span className="file-icon">
                  <FileText size={28} />
                </span>
                <h2>Revisar arquivo</h2>
                {selectedFile && (
                  <p role="status">
                    Arquivo em revisão: <strong>{selectedFile.name}</strong>
                  </p>
                )}
                <p>
                  Mercado Pago: extratos PDF, CSV e XLSX. Banco do Brasil: extrato CSV. Alelo
                  Alimentação: PDF com texto, com revisão da cobertura e dos movimentos.
                </p>
                {accounts.isPending ? (
                  <Loading />
                ) : accounts.isError ? (
                  <ErrorState error={accounts.error} />
                ) : (
                  <>
                    {needsPdfPassword(detectError) && !cardPreview && (
                      <>
                        <label>
                          CPF do titular do PDF (opcional)
                          <input
                            data-pdf-cpf
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={14}
                            value={pdfCpf}
                            disabled={busy || detecting}
                            onChange={(event) => setPdfCpf(event.target.value)}
                          />
                        </label>
                        <label>
                          {selectedFile?.name.toLowerCase().endsWith('.pdf')
                            ? 'Senha do PDF (se houver)'
                            : 'Senha do arquivo'}
                          <input
                            type="password"
                            autoComplete="off"
                            maxLength={128}
                            value={pdfPassword}
                            disabled={busy || detecting}
                            onChange={(event) => setPdfPassword(event.target.value)}
                          />
                        </label>
                      </>
                    )}
                    <input
                      ref={(element) => {
                        input.current = element;
                        if (element)
                          element.oncancel = () => {
                            automaticSelection.current = false;
                            batchPassword.current = '';
                            batchCpf.current = '';
                          };
                      }}
                      type="file"
                      multiple
                      disabled={busy || detecting}
                      accept="application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.pdf,.csv,.xlsx,.zip,.ofx"
                      hidden
                      onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = '';
                        if (!files.length) return;
                        pendingReviewJob.current = null;
                        if (automaticSelection.current || files.length > 1) {
                          const password = automaticSelection.current ? batchPassword.current : '';
                          const cpf = automaticSelection.current ? batchCpf.current : '';
                          automaticSelection.current = false;
                          batchPassword.current = '';
                          void automaticBatch.analyze(files, password, cpf);
                          batchCpf.current = '';
                        } else void chooseStatement(files[0]);
                      }}
                    />
                    {cardPreview ? (
                      <section aria-label="Prévia da fatura importada">
                        <p role="status">
                          <strong>Fatura lida para {monthLabel(cardPreview.billMonth)}</strong>
                        </p>
                        <p>
                          {cardPreview.parsed.lines.length} compras · Total da fatura{' '}
                          <strong className="tabular-nums">
                            {money(cardPreview.parsed.total)}
                          </strong>
                        </p>
                        <p className="field-help">
                          {cardPreview.status === 'confirmed'
                            ? 'Fatura confirmada.'
                            : 'Confira os lançamentos antes de aplicar a fatura ao cartão.'}
                        </p>
                        {cardPreview.parsed.dueDate && (
                          <p>
                            Vence em {cardPreview.parsed.dueDate.split('-').reverse().join('/')}
                          </p>
                        )}
                        {!cardPreview.parsed.summaryOnly &&
                          cardPreview.parsed.lines.reduce((sum, line) => sum + line.amount, 0) !==
                            cardPreview.parsed.total && (
                            <p className="field-help">
                              Compras:{' '}
                              {money(
                                cardPreview.parsed.lines.reduce(
                                  (sum, line) => sum + line.amount,
                                  0,
                                ),
                              )}
                              {cardPreview.parsed.balanceBreakdown && (
                                <>
                                  {' '}
                                  · Saldo anterior:{' '}
                                  {money(cardPreview.parsed.balanceBreakdown.previousBalance)} ·
                                  Pagamentos e créditos: −
                                  {money(cardPreview.parsed.balanceBreakdown.paymentsAndCredits)}
                                </>
                              )}
                            </p>
                          )}
                        {cardPreview.parsed.warnings.map((warning) => (
                          <p className="field-help" key={warning}>
                            {warning}
                          </p>
                        ))}
                        {cardPreview.replacesInvoiceId && cardPreview.status === 'review' && (
                          <CheckboxField
                            checked={replaceConfirmed}
                            onChange={(checked) => setReplaceConfirmed(checked)}
                          >
                            Substituir a importação já confirmada neste mês, preservando o histórico
                            anterior.
                          </CheckboxField>
                        )}
                        <ul className="card-invoice-import-preview">
                          {cardPreview.parsed.lines.map((line, index) => (
                            <li key={`${line.date}-${index}`}>
                              <span>
                                {line.description}
                                <small>
                                  {line.date}
                                  {line.installmentNumber
                                    ? ` · ${line.installmentNumber}/${line.installmentCount}`
                                    : ''}
                                </small>
                              </span>
                              <strong className="tabular-nums">{money(line.amount)}</strong>
                              <small>
                                {cardPreview.reconciliation[index]?.confidence === 'exact'
                                  ? 'Encontrado'
                                  : cardPreview.reconciliation[index]?.confidence === 'ambiguous'
                                    ? 'Revisar'
                                    : 'Novo'}
                              </small>
                            </li>
                          ))}
                        </ul>
                        {detectError && (
                          <p className="form-error" role="alert">
                            {detectError}
                          </p>
                        )}
                        {(cardPreview.status === 'review' || cardPreview.status === 'confirmed') &&
                          !cardPreview.parsed.summaryOnly &&
                          (cardPreview.parsed.lines.reduce((sum, line) => sum + line.amount, 0) ===
                            cardPreview.parsed.total ||
                            !!cardPreview.parsed.balanceBreakdown) && (
                            <Button
                              disabled={
                                busy || (!!cardPreview.replacesInvoiceId && !replaceConfirmed)
                              }
                              onClick={async () => {
                                setSaving(true);
                                setDetectError('');
                                try {
                                  setCardPreview(
                                    await request<NonNullable<typeof cardPreview>>(
                                      `/cards/invoices/${cardPreview.id}/confirm`,
                                      {
                                        method: 'POST',
                                        headers: {
                                          'If-Match': String(cardPreview.version),
                                          ...(cardPreview.status === 'confirmed'
                                            ? { 'X-Replaces-Invoice': cardPreview.id }
                                            : cardPreview.replacesInvoiceId && replaceConfirmed
                                              ? {
                                                  'X-Replaces-Invoice':
                                                    cardPreview.replacesInvoiceId,
                                                }
                                              : {}),
                                        },
                                      },
                                    ),
                                  );
                                  notices.success('Fatura confirmada.', { device: true });
                                  void client.invalidateQueries();
                                } catch (cause) {
                                  setDetectError(
                                    cause instanceof Error
                                      ? cause.message
                                      : 'Não foi possível confirmar a fatura.',
                                  );
                                } finally {
                                  setSaving(false);
                                }
                              }}
                            >
                              {busy
                                ? 'Confirmando…'
                                : cardPreview.status === 'confirmed'
                                  ? 'Reaplicar fatura deste mês em diante'
                                  : 'Confirmar e substituir compras deste mês em diante'}
                            </Button>
                          )}
                        <Link
                          className="button"
                          to={`/cards?card=${cardPreview.cardId}&month=${cardPreview.billMonth}`}
                        >
                          Abrir cartão <ArrowRight size={16} />
                        </Link>
                        <Button
                          className="secondary compact"
                          onClick={() => {
                            setCardPreview(null);
                            setReplaceConfirmed(false);
                            setSelectedFile(null);
                            setDetected(null);
                          }}
                        >
                          Importar outro arquivo
                        </Button>
                      </section>
                    ) : !selectedFile ? (
                      <Button
                        disabled={busy || detecting || !navigator.onLine}
                        onClick={() => input.current?.click()}
                      >
                        <Upload size={18} /> Selecionar fatura ou extrato
                      </Button>
                    ) : detecting ? (
                      <Loading />
                    ) : detected ? (
                      <>
                        <p role="status" className="field-help">
                          {detected.kind === 'card_invoice'
                            ? `Fatura de cartão${detected.institution ? ' ' + invoiceIssuers[detected.institution] : ''} · ${detected.summaryOnly ? 'Resumo identificado' : detected.itemCount + ' compras reconhecidas'}`
                            : `${detected.institution === 'alelo' ? 'Alelo Alimentação' : detected.institution === 'banco_do_brasil' ? 'Banco do Brasil' : detected.institution === 'c6' ? 'C6 Bank' : 'Mercado Pago'} · ${detected.itemCount} movimentos identificados`}
                        </p>
                        {detected.kind === 'card_invoice' ? (
                          <>
                            {detected.dueDate ? (
                              <p className="field-help">
                                Mês identificado no arquivo: {monthLabel(billMonth)}
                              </p>
                            ) : (
                              <label>
                                Mês da fatura
                                <MonthPicker
                                  required
                                  value={billMonth}
                                  onChange={(e) => setBillMonth(e.target.value)}
                                />
                              </label>
                            )}
                            <label>
                              Cartão de destino
                              <Select
                                value={cardDestination}
                                optionIcons={Object.fromEntries([
                                  ['__new__', issuerLogos[cardIssuer ?? '']],
                                  ...compatibleCards.map((item) => [
                                    item.id,
                                    issuerLogos[
                                      cardIssuer ??
                                        cardArtworkIssuer(suggestCardArtwork(item.name)) ??
                                        ''
                                    ],
                                  ]),
                                ])}
                                disabled={busy || !cards.data}
                                onChange={(e) => setDestination(e.target.value)}
                              >
                                <option value="" disabled>
                                  Selecione um cartão
                                </option>
                                <option value="__new__">
                                  {cardIssuer
                                    ? `Criar cartão ${invoiceIssuers[cardIssuer]}`
                                    : 'Criar cartão com esta fatura'}
                                </option>
                                {compatibleCards.map((item) => (
                                  <option value={item.id} key={item.id}>
                                    {item.name}
                                  </option>
                                ))}
                              </Select>
                            </label>
                            {cards.isError && <ErrorState error={cards.error} />}
                            {cardDestination === '__new__' && (
                              <>
                                <label>
                                  Nome do cartão
                                  <input
                                    required
                                    maxLength={100}
                                    value={newCardName}
                                    onChange={(e) => setNewCardName(e.target.value)}
                                  />
                                </label>
                                <label>
                                  Modelo do cartão
                                  <Select
                                    value={newCardArtwork}
                                    optionIcons={artworkIssuerLogos}
                                    onChange={(event) =>
                                      setManualArtwork(event.target.value as CardArtworkId | '')
                                    }
                                  >
                                    {!cardIssuer && <option value="">Visual padrão</option>}
                                    {availableArtwork.map((id) => (
                                      <option key={id} value={id}>
                                        {cardArtwork[id].label}
                                      </option>
                                    ))}
                                  </Select>
                                </label>
                                <div className="form-grid">
                                  <label>
                                    Fecha dia
                                    <input
                                      required
                                      type="number"
                                      min={1}
                                      max={31}
                                      value={closingDay}
                                      onChange={(e) => setClosingDay(e.target.value)}
                                    />
                                  </label>
                                  <label>
                                    Vence dia
                                    <input
                                      required
                                      type="number"
                                      min={1}
                                      max={31}
                                      value={dueDay}
                                      onChange={(e) => setDueDay(e.target.value)}
                                    />
                                  </label>
                                </div>
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <label>
                              Conta de destino
                              <Select
                                value={destination}
                                disabled={busy}
                                onChange={(e) => setDestination(e.target.value)}
                              >
                                <option value="__new__">Criar conta a partir deste extrato</option>
                                {accounts.data
                                  ?.filter(
                                    (item) =>
                                      !item.parentAccountId &&
                                      item.institution === detected.institution &&
                                      (detected.institution !== 'alelo' ||
                                        item.type === 'benefit_food'),
                                  )
                                  .map((item) => (
                                    <option value={item.id} key={item.id}>
                                      {item.name}
                                    </option>
                                  ))}
                              </Select>
                            </label>
                            {destination === '__new__' && (
                              <label>
                                Nome da nova conta
                                <input
                                  required
                                  maxLength={100}
                                  value={newAccountName}
                                  onChange={(e) => setNewAccountName(e.target.value)}
                                />
                              </label>
                            )}
                          </>
                        )}
                        {detectError && (
                          <p className="form-error" role="alert">
                            {detectError}
                          </p>
                        )}
                        <Button
                          disabled={
                            busy ||
                            !navigator.onLine ||
                            (detected.kind === 'card_invoice' &&
                              (!cards.data ||
                                !cardDestination ||
                                (cardDestination === '__new__' && !newCardName.trim()))) ||
                            (detected.kind === 'account_statement' &&
                              destination === '__new__' &&
                              !newAccountName.trim())
                          }
                          onClick={() => void continueStatement()}
                        >
                          {busy
                            ? 'Preparando revisão…'
                            : detected.kind === 'card_invoice'
                              ? 'Ler e conciliar fatura'
                              : 'Continuar para revisar'}{' '}
                          <ArrowRight size={16} />
                        </Button>
                        <Button
                          className="secondary compact"
                          disabled={busy}
                          onClick={() => {
                            setSelectedFile(null);
                            setDetected(null);
                            setDetectError('');
                          }}
                        >
                          Escolher outro arquivo
                        </Button>
                      </>
                    ) : (
                      <>
                        {detectError && (
                          <p className="form-error" role="alert">
                            {detectError}
                          </p>
                        )}
                        <Button
                          disabled={busy || detecting}
                          onClick={() => {
                            if (selectedFile)
                              void chooseStatement(selectedFile, undefined, undefined, true);
                          }}
                        >
                          Tentar ler novamente
                        </Button>
                        <p className="field-help">
                          Confira a mensagem acima e tente novamente. Para PDF protegido, informe o
                          CPF ou a senha nos campos acima. Se o formato não for suportado, use as
                          opções de cadastro manual.
                        </p>
                        <div className="inline-actions">
                          <Link className="button secondary" to="/accounts">
                            Adicionar conta manualmente
                          </Link>
                          <Link className="button secondary" to="/cards">
                            Adicionar cartão manualmente
                          </Link>
                          <Link className="button" to="/transactions">
                            Adicionar lançamento
                          </Link>
                        </div>
                        <Button
                          className="secondary compact"
                          onClick={() => {
                            setSelectedFile(null);
                            setDetectError('');
                          }}
                        >
                          Escolher outro arquivo
                        </Button>
                      </>
                    )}
                    {!cardPreview && (
                      <span className="field-help">
                        Primeiro identificamos o tipo de arquivo. Depois você escolhe um cadastro
                        existente ou cria um novo. PDF com texto, CSV UTF-8 ou XLSX · até 10 MB.
                      </span>
                    )}
                  </>
                )}
              </section>
              <div className="import-privacy-note" role="note">
                <ShieldCheck size={16} aria-hidden="true" />
                <p>
                  O arquivo fica criptografado durante a importação. Se houver pendência, você pode
                  recuperar o original por até 24 horas.
                </p>
              </div>
            </div>
            <UploadResults
              rows={uploads.rows}
              busy={busy}
              stopping={uploads.stopping}
              onStop={uploads.stop}
            />
          </div>
          <section hidden={view !== 'history'} className="panel history-panel">
            <div className="section-heading">
              <h2>Suas importações</h2>
            </div>
            {jobs.isError && <ErrorState error={jobs.error} retry={() => void jobs.refetch()} />}
            {failures.isError && (
              <ErrorState error={failures.error} retry={() => void failures.refetch()} />
            )}
            {[
              ...(jobs.data ?? []),
              ...(failures.data ?? []).map((failure) => ({
                ...failure,
                status: 'failed',
                reviewUrl: undefined,
                canRetry: false,
              })),
            ]
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
              .map((failure) => (
                <article
                  className="import-history-row import-job-row"
                  data-status={failure.status}
                  key={failure.id}
                >
                  <FileText size={20} aria-hidden="true" />
                  <div className="import-job-meta">
                    <strong>{failure.fileName}</strong>
                    <time dateTime={failure.createdAt}>
                      {importHistoryDate.format(new Date(failure.createdAt))}
                    </time>
                  </div>
                  <span className="badge import-job-status">
                    {failure.status === 'failed' && needsPdfPassword(failure.reason)
                      ? 'Aguardando senha'
                      : (importJobLabels[failure.status] ?? failure.status)}
                  </span>
                  {failure.status === 'failed' && (
                    <div className="import-job-diagnostic">
                      <CircleAlert size={16} aria-hidden="true" />
                      <div>
                        <p>
                          {failure.reason && failure.reason !== genericImportFailure
                            ? failure.reason
                            : 'A causa desta falha não foi registrada. Processe o arquivo novamente para obter um diagnóstico.'}
                        </p>
                        {!needsPdfPassword(failure.reason) && (
                          <details>
                            <summary>Referência para suporte</summary>
                            <code>{failure.id}</code>
                          </details>
                        )}
                      </div>
                    </div>
                  )}
                  {failure.status === 'review' && failure.reason && (
                    <p className="import-job-review-note">{failure.reason}</p>
                  )}
                  {failure.reviewUrl && (
                    <Link className="button secondary import-job-action" to={failure.reviewUrl}>
                      {failure.status === 'review' ? 'Revisar' : 'Abrir'}
                    </Link>
                  )}
                  {failure.status === 'review' && !failure.reviewUrl && failure.canRetry && (
                    <Button
                      className="secondary import-job-action"
                      disabled={busy || detecting}
                      onClick={async () => {
                        try {
                          const source = await request<{ fileName: string; bytes: string }>(
                            `/imports/jobs/${failure.id}/review-source`,
                          );
                          const bytes = Uint8Array.from(atob(source.bytes), (char) =>
                            char.charCodeAt(0),
                          );
                          setView('upload');
                          pendingReviewJob.current = failure.id;
                          await chooseStatement(new File([bytes], source.fileName));
                          setReviewRequest((count) => count + 1);
                        } catch (cause) {
                          notices.error(
                            cause instanceof Error
                              ? cause.message
                              : 'Não foi possível abrir o arquivo.',
                          );
                        }
                      }}
                    >
                      Escolher destino
                    </Button>
                  )}
                  {(failure.status === 'failed' ||
                    (failure.status === 'review' && !failure.reviewUrl && !failure.canRetry)) && (
                    <div className="import-job-action import-job-recovery">
                      {failure.status === 'failed' && needsPdfPassword(failure.reason) ? (
                        <Button
                          className="secondary"
                          disabled={busy || detecting}
                          onClick={() =>
                            setUnlockJob({
                              id: failure.id,
                              fileName: failure.fileName,
                              canRetry: !!failure.canRetry,
                            })
                          }
                        >
                          Informar senha
                        </Button>
                      ) : (
                        (failure.canRetry || automaticBatch.failedFile(failure.id)) && (
                          <Button
                            className="secondary"
                            disabled={busy || detecting}
                            onClick={async () => {
                              if (failure.canRetry) {
                                try {
                                  await request(`/imports/jobs/${failure.id}/retry`, {
                                    method: 'POST',
                                  });
                                  void jobs.refetch();
                                } catch (cause) {
                                  notices.error(
                                    cause instanceof Error
                                      ? cause.message
                                      : 'Não foi possível reprocessar.',
                                  );
                                }
                                return;
                              }
                              const file = automaticBatch.failedFile(failure.id);
                              if (!file) return;
                              setView('upload');
                              void automaticBatch.analyze([file], '');
                            }}
                          >
                            Reprocessar
                          </Button>
                        )
                      )}
                      <Button
                        className="secondary"
                        disabled={busy || detecting}
                        onClick={() => {
                          automaticSelection.current = true;
                          batchPassword.current = '';
                          batchCpf.current = '';
                          setView('upload');
                          input.current?.click();
                        }}
                      >
                        Enviar outro
                      </Button>
                    </div>
                  )}
                </article>
              ))}
            {history.isPending || jobs.isPending || failures.isPending ? (
              <Loading />
            ) : history.isError ? (
              <ErrorState error={history.error} />
            ) : standaloneHistory.length ? (
              standaloneHistory.map((item) => (
                <Link className="import-history-row" to={'/imports/' + item.id} key={item.id}>
                  <FileText size={20} />
                  <div>
                    <strong>{item.fileName}</strong>
                    <span>{new Date(item.createdAt).toLocaleDateString('pt-BR')}</span>
                  </div>
                  <span className={`badge ${item.status === 'confirmed' ? 'success' : ''}`}>
                    {item.status === 'confirmed'
                      ? 'Concluído'
                      : item.status === 'history'
                        ? 'Só consulta'
                        : item.status === 'reversed'
                          ? 'Desfeito'
                          : 'Aguardando revisão'}
                  </span>
                  <ChevronRight size={16} />
                </Link>
              ))
            ) : jobs.data?.length ||
              failures.data?.length ||
              jobs.isError ||
              failures.isError ? null : (
              <EmptyState
                icon={<EmptyStateIcon size={28} strokeWidth={1.5} />}
                title="Seu histórico começa no primeiro arquivo"
              >
                Cada importação fica registrada para você conferir depois.
              </EmptyState>
            )}
          </section>
          <Modal
            open={unlockJob !== null}
            onOpenChange={(open) => {
              if (!open) closeUnlock();
            }}
            title="Desbloquear arquivo"
            description={unlockJob?.fileName}
          >
            {unlockJob && (
              <FinanceForm
                label={unlockJob.canRetry ? 'Continuar importação' : 'Selecionar arquivo'}
                disabled={!unlockPassword}
                onSubmit={async () => {
                  if (unlockJob.canRetry) {
                    await request(`/imports/jobs/${unlockJob.id}/retry`, {
                      method: 'POST',
                      body: jsonBody({ password: unlockPassword }),
                    });
                    automaticBatch.forgetJob(unlockJob.id);
                    setView('history');
                    void jobs.refetch();
                  } else {
                    setView('upload');
                    automaticSelection.current = true;
                    batchPassword.current = unlockPassword;
                    batchCpf.current = '';
                    input.current?.click();
                  }
                  closeUnlock();
                }}
              >
                <label>
                  Senha do arquivo
                  <input
                    type="password"
                    autoComplete="off"
                    maxLength={128}
                    required
                    value={unlockPassword}
                    onChange={(event) => setUnlockPassword(event.target.value)}
                  />
                </label>
                <p className="field-help">
                  Para arquivos do C6, tente os 6 primeiros dígitos do CPF do titular.
                </p>
                {!unlockJob.canRetry && (
                  <p className="field-help">
                    O original expirou. Selecione o mesmo arquivo para continuar.
                  </p>
                )}
              </FinanceForm>
            )}
          </Modal>
        </>
      )}
    </div>
  );
}
