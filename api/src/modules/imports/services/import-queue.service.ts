import { recognizeMovement } from '../mappers/movement-engine.js';
import { ImportInvoices } from '../../../core/integration/import-invoices.js';
import { randomUUID } from 'node:crypto';
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';
import { FinancialCryptoService } from '../../../core/crypto/financial-crypto.js';
import { ImportsService } from './imports.service.js';
import { pdfPasswords, type PdfCredentials } from '../../../core/financial-files/pdf-passwords.js';
import { isEstimatedInstallmentYearWarning } from '../../../core/financial-files/invoice-values.js';
import {
  comparableCounterpartyIdentifier,
  isSpecificCounterpartyIdentifier,
} from '../../../core/integration/index.js';

const stageLabels = {
  open: 'abrir o arquivo salvo',
  detect: 'identificar o documento',
  prepare: 'preparar a revisão',
  confirm: 'confirmar a importação',
  save: 'atualizar o histórico',
} as const;
type ImportStage = keyof typeof stageLabels;
const cardPaymentDescription = /pagamento.*fatura|CREDIFFATO|LUIZA CRED/i;

function fileNameFromUpload(name: string) {
  // Multer can decode UTF-8 multipart filenames as Latin-1.
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return Array.from(name).some((letter) => letter.charCodeAt(0) > 255) || decoded.includes('\uFFFD')
    ? name
    : decoded;
}

@Injectable()
export class ImportQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ImportQueueService.name);
  private readonly running = new Set<string>();

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(FinancialCryptoService) private readonly crypto: FinancialCryptoService,
    @Inject(ImportInvoices) private readonly invoices: ImportInvoices,
    @Inject(ImportsService) private readonly imports: ImportsService,
  ) {}

  private sweepTimer?: ReturnType<typeof setInterval>;
  private sweeping = false;

  onModuleInit() {
    this.sweepTimer = setInterval(() => void this.sweep(), 15_000);
    this.sweepTimer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweepTimer);
  }

  private async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const scopes = await this.db.forUser(
        '00000000-0000-0000-0000-000000000000',
        () =>
          this.db.query<{ actor_id: string; workspace_id: string }>(
            'SELECT * FROM wallet.pending_import_scopes()',
          ),
        false,
        null,
      );
      for (const scope of scopes) this.wake(scope.actor_id, scope.workspace_id);
    } catch {
      this.logger.warn('Não foi possível retomar as importações pendentes.');
    } finally {
      this.sweeping = false;
    }
  }

  async preference(actor: string, automatic?: boolean) {
    return this.db.forUser(
      actor,
      async () => {
        if (automatic !== undefined) {
          await this.db.query(
            'INSERT INTO wallet.import_preferences(automatic) VALUES($1) ON CONFLICT(workspace_id) DO UPDATE SET automatic=EXCLUDED.automatic',
            [automatic],
          );
        }
        const [row] = await this.db.query('SELECT automatic FROM wallet.import_preferences');
        return { automatic: row?.automatic === true };
      },
      automatic === undefined,
    );
  }

  async enqueue(actor: string, file: Express.Multer.File, password?: string, cpf?: string) {
    const id = randomUUID();
    const workspace = await this.db.forUser(actor, async () => {
      const workspaceId = this.db.workspaceId;
      const payload = await this.crypto.encrypt(workspaceId, 'import-job', id, {
        automatic:
          (await this.db.query('SELECT automatic FROM wallet.import_preferences'))[0]?.automatic ===
          true,
        bytes: file.buffer.toString('base64'),
        password,
        cpf,
      });
      await this.db.query('INSERT INTO wallet.import_jobs(id,file_name,payload) VALUES($1,$2,$3)', [
        id,
        fileNameFromUpload(file.originalname).slice(0, 160),
        payload,
      ]);
      return workspaceId;
    });
    this.wake(actor, workspace);
    return { id };
  }

  async list(actor: string) {
    const { workspace, jobs } = await this.db.forUser(
      actor,
      async () => ({
        workspace: this.db.workspaceId,
        jobs: await this.db.query(
          `SELECT j.id,j.file_name AS "fileName",
          CASE WHEN j.status='review' AND (b.status='confirmed' OR i.status='confirmed')
            THEN 'completed' ELSE j.status END AS status,
          j.reason,j.statement_id AS "statementId",CASE WHEN i.status='review' THEN '/imports?fatura=' || i.id::text
            ELSE j.review_url END AS "reviewUrl",
          (j.payload IS NOT NULL AND j.created_at >= now()-interval '24 hours') AS "canRetry",
          j.created_at AS "createdAt"
          FROM wallet.import_jobs j
          LEFT JOIN wallet.import_batches b ON b.id=j.statement_id
          LEFT JOIN wallet.card_invoice_imports i ON i.id=j.invoice_id
          ORDER BY j.created_at DESC LIMIT 100`,
        ),
      }),
      true,
    );
    this.wake(actor, workspace);
    return jobs.map((job) => ({ ...job, fileName: fileNameFromUpload(job.fileName) }));
  }

  async reviewSource(actor: string, id: string) {
    return this.db.forUser(
      actor,
      async () => {
        const [job] = await this.db.query(
          `SELECT file_name,payload FROM wallet.import_jobs
         WHERE id=$1 AND status='review' AND review_url IS NULL
         AND payload IS NOT NULL AND created_at >= now()-interval '24 hours'`,
          [id],
        );
        if (!job) throw new NotFoundException('O original expirou. Envie o arquivo novamente.');
        const source = await this.crypto.decrypt<{ bytes: string }>(
          this.db.workspaceId,
          'import-job',
          id,
          job.payload,
        );
        return { fileName: fileNameFromUpload(job.file_name), bytes: source.bytes };
      },
      true,
    );
  }

  async linkReview(actor: string, id: string, kind: 'statement' | 'invoice', resourceId: string) {
    return this.db.forUser(actor, async () => {
      const [resource] = await this.db.query(
        kind === 'statement'
          ? 'SELECT id FROM wallet.import_batches WHERE id=$1 AND workspace_id=wallet.current_workspace_id()'
          : 'SELECT id,card_id,bill_month FROM wallet.card_invoice_imports WHERE id=$1 AND workspace_id=wallet.current_workspace_id()',
        [resourceId],
      );
      if (!resource) throw new NotFoundException('Prévia não encontrada.');
      const url =
        kind === 'statement'
          ? `/imports/${resourceId}`
          : `/cards?card=${resource.card_id}&month=${resource.bill_month}`;
      await this.db.query(
        `UPDATE wallet.import_jobs SET review_url=$2,payload=NULL,statement_id=$3,invoice_id=$4
         WHERE id=$1 AND status='review' AND review_url IS NULL`,
        [id, url, kind === 'statement' ? resourceId : null, kind === 'invoice' ? resourceId : null],
      );
      return { reviewUrl: url };
    });
  }

  async retry(actor: string, id: string, credentials: PdfCredentials = {}) {
    const replaceCredentials = pdfPasswords(credentials).length > 0;
    const workspace = await this.db.forUser(actor, async () => {
      const [job] = await this.db.query(
        `SELECT payload FROM wallet.import_jobs
         WHERE id=$1 AND status='failed' AND payload IS NOT NULL
         AND created_at >= now()-interval '24 hours' FOR UPDATE`,
        [id],
      );
      if (!job) throw new NotFoundException('O original expirou. Envie o arquivo novamente.');
      const workspaceId = this.db.workspaceId;
      let payload = job.payload;
      if (replaceCredentials) {
        const source = await this.crypto.decrypt<{ bytes: string; automatic?: boolean }>(
          workspaceId,
          'import-job',
          id,
          payload,
        );
        payload = await this.crypto.encrypt(workspaceId, 'import-job', id, {
          ...source,
          password: credentials.password,
          cpf: credentials.cpf,
        });
      }
      await this.db.query(
        "UPDATE wallet.import_jobs SET status='queued',started_at=NULL,reason=NULL,payload=$2 WHERE id=$1",
        [id, payload],
      );
      return this.db.workspaceId;
    });
    this.wake(actor, workspace);
    return { id };
  }

  async status(actor: string, id: string) {
    const { workspace, status } = await this.db.forUser(
      actor,
      async () => {
        const [job] = await this.db.query(
          `SELECT status,reason,result,
          CASE WHEN status='review' AND invoice_id IS NOT NULL THEN '/imports?fatura=' || invoice_id::text
            ELSE review_url END AS review_url FROM wallet.import_jobs WHERE id=$1`,
          [id],
        );
        if (!job) throw new NotFoundException('Importação não encontrada.');
        const workspace = this.db.workspaceId;
        const detected = job.result
          ? await this.crypto.decrypt(workspace, 'import-job-result', id, job.result)
          : undefined;
        return {
          workspace,
          status: { status: job.status, reason: job.reason, reviewUrl: job.review_url, detected },
        };
      },
      true,
    );
    this.wake(actor, workspace);
    return status;
  }

  private wake(actor: string, workspace: string) {
    if (this.running.has(actor) || this.running.size >= 3) return;
    this.running.add(actor);
    this.db.withWorkspace(workspace, () => {
      void this.drain(actor, workspace)
        .catch(() => this.logger.warn('Não foi possível avançar a fila de importação.'))
        .finally(() => this.running.delete(actor));
    });
  }

  private async drain(actor: string, workspace: string) {
    const run = <T>(action: () => Promise<T>) => this.db.forUser(actor, action, false, workspace);
    await run(() =>
      this.db.query(
        "UPDATE wallet.import_jobs SET payload=NULL WHERE status='failed' AND payload IS NOT NULL AND created_at < now()-interval '24 hours'",
      ),
    );
    while (true) {
      const [job] = await run(() =>
        this.db.query(
          `UPDATE wallet.import_jobs SET status='processing',started_at=now()
          WHERE id=(SELECT id FROM wallet.import_jobs
          WHERE status='queued' OR (status='processing' AND started_at < now()-interval '15 minutes')
          ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id,file_name,payload,started_at::text AS lease`,
        ),
      );
      if (!job) return;
      let stage: ImportStage = 'open';
      try {
        const source = await run(() =>
          this.crypto.decrypt<{
            automatic?: boolean;
            bytes: string;
            password?: string;
            cpf?: string;
          }>(workspace, 'import-job', job.id, job.payload),
        );
        stage = 'detect';
        const detected = await this.imports.detect(
          actor,
          Buffer.from(source.bytes, 'base64'),
          fileNameFromUpload(job.file_name),
          undefined,
          source.password,
          source.cpf,
        );
        stage = 'prepare';
        const prepared = await this.prepare(
          run,
          actor,
          { id: job.id, file_name: fileNameFromUpload(job.file_name) },
          source,
          detected,
        );
        let status = prepared?.status ?? 'review';
        let reason =
          prepared?.reason ?? (prepared ? null : 'Escolha a conta ou o cartão de destino.');
        if (prepared?.confirm) {
          stage = 'confirm';
          try {
            await run(prepared.confirm);
            status = 'completed';
            reason = null;
          } catch (error) {
            if (!(error instanceof HttpException) || ![409, 412, 422].includes(error.getStatus()))
              throw error;
            reason = error.message.slice(0, 400);
          }
        }
        stage = 'save';
        await run(async () => {
          const result = await this.crypto.encrypt(
            workspace,
            'import-job-result',
            job.id,
            detected,
          );
          await this.db.query(
            'UPDATE wallet.import_jobs SET status=$2,reason=$8,payload=CASE WHEN $4::text IS NULL THEN payload ELSE NULL END,result=$3,review_url=$4,statement_id=$6,invoice_id=$7 WHERE id=$1 AND started_at=$5',
            [
              job.id,
              status,
              result,
              prepared?.url ?? null,
              job.lease,
              prepared?.statementId ?? null,
              prepared?.invoiceId ?? null,
              reason?.slice(0, 400) ?? null,
            ],
          );
        });
      } catch (error) {
        const knownError = error instanceof HttpException && error.getStatus() < 500;
        const reason = knownError
          ? error.message.slice(0, 400)
          : `Não foi possível ${stageLabels[stage]}. Tente reprocessar. Se persistir, use a referência ao pedir suporte.`;
        if (!knownError) {
          const code = (error as { code?: unknown } | null)?.code;
          const safeCode =
            typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'internal';
          this.logger.warn(`Import job ${job.id} failed at ${stage} (${safeCode}).`);
        }
        await run(() =>
          this.db.query(
            "UPDATE wallet.import_jobs SET status='failed',reason=$2 WHERE id=$1 AND started_at=$3",
            [job.id, reason, job.lease],
          ),
        );
      }
    }
  }
  private async prepare(
    run: <T>(action: () => Promise<T>) => Promise<T>,
    actor: string,
    job: { id: string; file_name: string },
    source: { bytes: string; automatic?: boolean; password?: string; cpf?: string },
    detected: Awaited<ReturnType<ImportsService['detect']>>,
  ): Promise<
    | {
        status: string;
        url: string;
        statementId?: string;
        invoiceId?: string;
        reason?: string;
        confirm?: () => Promise<unknown>;
      }
    | undefined
  > {
    const buffer = Buffer.from(source.bytes, 'base64');
    const originalname = job.file_name;
    if (detected.kind === 'card_invoice') {
      if (!detected.institution || !detected.automaticMonth || detected.summaryOnly) return;
      return run(async () => {
        const destinations = await this.invoices.destinations(detected.institution!);
        if (destinations.length !== 1) return;
        const card = destinations[0];
        const draft = await this.invoices.import(
          card.id,
          detected.automaticMonth!,
          { buffer, originalname } as Express.Multer.File,
          source.password,
          source.cpf,
        );
        const url = `/cards?card=${card.id}&month=${draft.billMonth}`;
        if (draft.status === 'confirmed') return { status: 'completed', url, invoiceId: draft.id };
        const [newerCycle] = await this.db.query(
          `SELECT 1 FROM wallet.card_invoice_imports
           WHERE workspace_id=wallet.current_workspace_id() AND card_id=$1
             AND bill_month>$2 AND status='confirmed' LIMIT 1`,
          [card.id, draft.billMonth],
        );
        const reason = !source.automatic
          ? 'A importação automática estava desligada no envio.'
          : draft.replacesInvoiceId
            ? 'Já existe uma fatura importada neste mês. Confirme a substituição.'
            : newerCycle
              ? 'Há uma fatura importada em um mês posterior. Revise o impacto nas parcelas.'
              : draft.reconciliation.some((item) => item.confidence === 'ambiguous')
                ? 'Algumas compras têm mais de um vínculo possível. Confira a conciliação.'
                : draft.parsed.warnings.find(
                    (warning) => !isEstimatedInstallmentYearWarning(warning),
                  );
        if (!reason && draft.status === 'review') {
          return {
            status: 'review',
            url,
            invoiceId: draft.id,
            confirm: () => this.invoices.confirm(draft.id, String(draft.version)),
          };
        }
        return { status: 'review', url, invoiceId: draft.id, reason };
      });
    }
    const accounts = await run(() =>
      this.db.query(
        `SELECT id FROM wallet.financial_accounts
       WHERE workspace_id=wallet.current_workspace_id() AND institution=$1 AND archived_at IS NULL
       AND parent_account_id IS NULL AND type NOT IN ('credit_card','investment') AND ($1<>'alelo' OR type='benefit_food') LIMIT 2`,
        [detected.institution],
      ),
    );
    if (accounts.length !== 1) return;
    const account = await run(() => this.imports.sourceAccount(accounts[0].id));
    const statement = await this.imports.extract(
      actor,
      buffer,
      originalname,
      account.institution,
      source,
    );
    return run(async () => {
      let draft = await this.imports.upload(account.id, buffer, originalname, statement);
      const url = `/imports/${draft.id}`;
      if (draft.status === 'confirmed') return { status: 'completed', url, statementId: draft.id };
      const { cardPayments, links } =
        source.automatic && draft.status === 'draft'
          ? await this.statementPaymentLinks(draft, account.institution)
          : { cardPayments: new Set<string>(), links: [] };
      const items = draft.items.filter((item) => !item.duplicateLocked);
      const hasBankBalanceReference =
        account.institution === 'mercado_pago' &&
        draft.reconciliationCapability === 'running_balance' &&
        draft.items.every((item) => !!item.sourceOperationId);
      const reasons = [
        items.some(
          (item) =>
            item.selected && item.pocketReferenceKey && item.pocketReferenceCovered === undefined,
        ) && 'Confira se os movimentos já estão no saldo de referência do cofrinho.',
        !source.automatic && 'A importação automática estava desligada no envio.',
        draft.status !== 'draft' &&
          'Este extrato já tem um histórico. Confira a revisão existente.',
        draft.openingMismatch &&
          !draft.willInitializeOpening &&
          !hasBankBalanceReference &&
          'O saldo inicial do extrato difere do saldo registrado na conta.',
        items.some((item) => item.action === 'review' || item.duplicateCandidate) &&
          'Há movimentos com possíveis duplicidades ou vínculos pendentes.',
        items.some(
          (item) =>
            item.selected &&
            item.action === 'create' &&
            item.transactionType === 'unclassified' &&
            !links.some((link) => link.itemId === item.id),
        ) && 'Há movimentos novos que precisam de classificação.',
        items.some(
          (item) =>
            item.selected &&
            !item.cardId &&
            !(item.pocketMovement && item.pocketId !== undefined) &&
            (cardPayments.has(item.id) ||
              (item.amount < 0 &&
                (recognizeMovement(account.institution, item).kind === 'cardPayment' ||
                  cardPaymentDescription.test(item.description)))) &&
            !links.some((link) => link.itemId === item.id),
        ) && 'Há pagamentos de cartão que precisam ser vinculados a uma fatura.',
        (!draft.items.length ||
          items.some(
            (item) =>
              !item.selected ||
              (item.action !== 'create' &&
                !(item.action === 'reconcile' && item.linkedTransactionId)),
          )) &&
          'Confira a seleção dos movimentos antes de confirmar.',
      ];
      const reason = reasons.filter(Boolean).join(' ');
      if (!reason) {
        return {
          status: 'review',
          url,
          statementId: draft.id,
          confirm: async () => {
            for (const {
              itemId,
              cardId,
              month,
              counterpartyId,
              linkedTransactionId,
              confirmNew,
            } of links) {
              draft = await this.imports.review(
                draft.id,
                itemId,
                {
                  selected: true,
                  transactionType: 'expense',
                  cardId,
                  cardBillMonth: month,
                  categoryId: null,
                  counterpartyId,
                  linkedTransactionId,
                  confirmNew,
                },
                String(draft.version),
              );
            }
            return this.imports.confirm(draft.id, draft.version, `queue:${job.id}`);
          },
        };
      }
      return {
        status: 'review',
        url,
        statementId: draft.id,
        reason,
      };
    });
  }

  private async statementPaymentLinks(
    draft: Awaited<ReturnType<ImportsService['upload']>>,
    institution: string,
  ) {
    const eligible = draft.items.filter(
      (item) =>
        item.selected &&
        !item.cardId &&
        !item.refundOfId &&
        !item.refundItemId &&
        !(item.pocketMovement && item.pocketId !== undefined) &&
        item.amount < 0 &&
        (item.action === 'create' || (item.action === 'reconcile' && item.linkedTransactionId)),
    );
    const rules = eligible.length
      ? await this.db.query<{ id: string; name: string; payment_card_id: string | null }>(
          'SELECT id,name,payment_card_id FROM wallet.counterparties WHERE enabled',
        )
      : [];
    const mapped = new Map(rules.map((rule) => [rule.id, rule]));
    const byName = new Map<string, (typeof rules)[number] | null>();
    for (const rule of rules) {
      const name = comparableCounterpartyIdentifier(rule.name);
      if (!isSpecificCounterpartyIdentifier(name)) continue;
      byName.set(name, byName.has(name) ? null : rule);
    }
    const isMercadoPagoPayment = (description: string) =>
      institution === 'mercado_pago' &&
      comparableCounterpartyIdentifier(description) === 'pagamento de fatura cartao de credito';
    const bankDestinations = eligible.some((item) => isMercadoPagoPayment(item.description))
      ? await this.invoices.destinations('mercado_pago')
      : [];
    const cardPayments = new Set<string>();
    const candidates = eligible.flatMap((item) => {
      const agent = item.counterpartyId
        ? mapped.get(item.counterpartyId)
        : item.counterpartyName
          ? null
          : byName.get(comparableCounterpartyIdentifier(item.description));
      const cardId = agent?.payment_card_id;
      const recognized = isMercadoPagoPayment(item.description);
      if (!cardId && !recognized) return [];
      cardPayments.add(item.id);
      return (cardId ? [cardId] : bankDestinations.map((card) => card.id)).map((id) => ({
        itemId: item.id,
        cardId: id,
        counterpartyId: cardId ? agent?.id : (item.counterpartyId ?? undefined),
        linkedTransactionId:
          item.linkedTransactionId && item.candidateIds?.includes(item.linkedTransactionId)
            ? item.linkedTransactionId
            : undefined,
        confirmNew: item.confirmNew,
        month: item.transactionDate.slice(0, 7),
        amount: -item.amount,
      }));
    });
    const targets = candidates.length ? await this.invoices.paymentTargets() : [];
    const exact = candidates.filter((link) =>
      targets.some(
        (target) =>
          target.cardId === link.cardId &&
          target.month === link.month &&
          target.remaining === link.amount,
      ),
    );
    const links = exact.filter(
      (link) =>
        !exact.some(
          (other) =>
            other !== link &&
            (other.itemId === link.itemId ||
              (other.cardId === link.cardId && other.month === link.month)),
        ),
    );
    return { cardPayments, links };
  }
}
