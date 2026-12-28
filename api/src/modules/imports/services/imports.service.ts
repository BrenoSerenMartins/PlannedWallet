import { recognizeMovement } from '../mappers/movement-engine.js';
import { importSourceEvidence } from './import-source-evidence.js';
import { trustedHistory, uniqueRefundPairs } from './movement-recognition.js';
import { sourceEvidenceKey } from '../../../core/integration/index.js';
import { compareStatement } from './statement-closure.js';
import { isoDate } from '../../../core/rest/index.js';
import type { PdfCredentials } from '../../../core/financial-files/pdf-passwords.js';
import {
  extractInstitutionStatement,
  mapInstitutionStatement,
  statementMapperVersion,
} from './statement-institution.js';
import { ImportReconciliationService } from './import-reconciliation.service.js';
import {
  ConflictException,
  Optional,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  comparableCounterpartyIdentifier as normalize,
  CARD_IMPORT_PAYMENTS,
  type CardImportPayments,
  ACCOUNT_BALANCE_BASIS,
  type AccountBalanceBasis,
  COUNTERPARTY_RULES,
  type CounterpartyRules,
  ACCOUNT_READS,
  LEDGER_WRITES,
  LEDGER_READS,
  type LedgerReads,
  COMMAND_RECEIPTS,
  CATEGORY_READS,
  type AccountReads,
  type LedgerWrites,
  type CommandReceipts,
  type CategoryReads,
} from '../../../core/integration/index.js';
import { manualBalanceReferenceKey } from '../../../core/integration/balance-basis.js';
import { requireVersion } from '../../../core/rest/index.js';
import { ImportsRepository } from '../repositories/imports.repository.js';
import { mercadoPagoSourceFormat } from '../mappers/mercado-pago/statement.mapper.js';
import type { ParsedStatement } from '../contracts/statement.js';
import { invoiceFilenameDate } from '../../../core/financial-files/invoice-filename-date.js';
import { readCardInvoice } from '../../../core/financial-files/card-invoice-reader.js';
import { matchPocket, pocketMovement } from './pocket-matching.js';
import type { ReviewItemDto } from '../dto/import.dto.js';
@Injectable()
export class ImportsService {
  private readonly activeExtractions = new Set<string>();
  async extract(
    userId: string,
    buffer: Buffer,
    fileName = 'statement.pdf',
    institution = 'mercado_pago',
    credentials?: PdfCredentials,
  ) {
    if (this.activeExtractions.has(userId))
      throw new ConflictException('Já existe uma leitura em andamento.');
    this.activeExtractions.add(userId);
    try {
      const statement = await extractInstitutionStatement(
        institution,
        buffer,
        fileName,
        credentials,
      );
      this.assertConsumerStatement(statement.reportType);
      return statement;
    } finally {
      this.activeExtractions.delete(userId);
    }
  }
  async detect(
    userId: string,
    buffer: Buffer,
    fileName = 'statement.pdf',
    billMonth = new Date().toISOString().slice(0, 7),
    password?: string,
    cpf?: string,
  ) {
    if (this.activeExtractions.has(userId))
      throw new ConflictException('Já existe uma leitura em andamento.');
    this.activeExtractions.add(userId);
    try {
      let lastError: unknown;
      const c6File = /(?:^extrato-da-sua-conta-[0-9A-Z]{26}\.(?:pdf|xlsx)$|\.(?:zip|ofx)$)/i.test(
        fileName,
      );
      for (const institution of c6File
        ? ['c6']
        : ['alelo', 'mercado_pago', 'banco_do_brasil', 'c6']) {
        try {
          const statement = await extractInstitutionStatement(institution, buffer, fileName, {
            password,
            cpf,
          });
          this.assertConsumerStatement(statement.reportType);
          const months = [
            ...new Set(statement.items.map((item) => item.transactionDate.slice(0, 7))),
          ].sort();
          return {
            openingBalance: statement.openingBalance,
            closingBalance: statement.closingBalance,
            months,
            periodStart: statement.items[0]?.transactionDate ?? null,
            periodEnd: statement.items.at(-1)?.transactionDate ?? null,
            kind: 'account_statement',
            institution,
            reportType: statement.reportType ?? 'account_statement',
            itemCount: statement.items.length,
            sourceFormat: statement.sourceFormat ?? 'pdf',
          };
        } catch (error) {
          lastError = error;
        }
      }
      if (c6File || (lastError instanceof Error && /^Arquivo protegido/i.test(lastError.message))) {
        if (lastError instanceof Error && /^PDF protegido/i.test(lastError.message))
          throw new UnprocessableEntityException(
            `${lastError.message} Para extratos C6, use os 6 primeiros dígitos do CPF.`,
          );
        throw lastError;
      }
      try {
        const invoice = await readCardInvoice(buffer, fileName, billMonth, password, cpf);
        return {
          total: invoice.total,
          automaticMonth: invoice.dueDate?.slice(0, 7) ?? null,
          monthSource: invoice.dueDate
            ? invoice.sourceFormat === 'csv' && invoiceFilenameDate(fileName)
              ? 'filename'
              : 'document'
            : null,
          dueDate: invoice.dueDate ?? null,
          warnings: invoice.warnings,
          kind: 'card_invoice',
          institution: invoice.institution ?? null,
          artwork: invoice.artwork ?? null,
          reportType: 'card_invoice',
          summaryOnly: invoice.summaryOnly ?? false,
          itemCount: invoice.lines.length,
          sourceFormat: invoice.sourceFormat,
          billMonth: invoice.dueDate?.slice(0, 7) ?? invoice.billMonth,
        };
      } catch (error) {
        throw error ?? lastError ?? new UnprocessableEntityException('Formato não reconhecido.');
      }
    } finally {
      this.activeExtractions.delete(userId);
    }
  }
  constructor(
    @Inject(ImportsRepository) private readonly repository: ImportsRepository,
    @Inject(ACCOUNT_READS) private readonly accounts: AccountReads,
    @Inject(LEDGER_WRITES) private readonly ledger: LedgerWrites,
    @Inject(COMMAND_RECEIPTS) private readonly receipts: CommandReceipts,
    @Inject(CATEGORY_READS) private readonly categories: CategoryReads,
    @Inject(LEDGER_READS) private readonly ledgerReads: LedgerReads,
    @Inject(ImportReconciliationService)
    private readonly reconciliation: ImportReconciliationService,
    @Inject(COUNTERPARTY_RULES) private readonly counterparties: CounterpartyRules,
    @Inject(ACCOUNT_BALANCE_BASIS) private readonly balanceBasis: AccountBalanceBasis,
    @Optional() @Inject(CARD_IMPORT_PAYMENTS) private readonly cardPayments?: CardImportPayments,
  ) {}
  private assertConsumerStatement(reportType: string | undefined) {
    if (reportType === 'settlement')
      throw new UnprocessableEntityException(
        'Este arquivo é um relatório EDI de liquidações. Importe o extrato de conta do Mercado Pago em PDF, CSV ou XLSX.',
      );
  }
  async requireStatementImport(id: string) {
    this.assertConsumerStatement((await this.get(id)).report_type);
  }
  async sourceAccount(accountId: string) {
    const account = await this.accounts.find(accountId);
    if (account.parentAccountId)
      throw new UnprocessableEntityException(
        'Importe o extrato pela conta bancária vinculada ao cofrinho.',
      );
    if (!['mercado_pago', 'alelo', 'banco_do_brasil', 'c6'].includes(account.institution))
      throw new UnprocessableEntityException('Esta instituição ainda não possui importador.');
    return account;
  }
  list() {
    return this.repository.list();
  }
  async get(id: string, lock = false) {
    const batch = await this.repository.get(id, lock);
    if (!batch) throw new NotFoundException('Importação não encontrada.');
    return batch;
  }
  private assertDraft(batch: Record<string, any>) {
    if (batch.status !== 'draft')
      throw new ConflictException('Esta importação não está em revisão.');
    if (new Date(batch.expires_at).getTime() <= Date.now())
      throw new GoneException('A revisão expirou. Envie o arquivo novamente.');
  }
  private async pockets(accountId: string) {
    return (await this.accounts.list()).filter(
      (a) => a.parentAccountId === accountId && !a.archived,
    );
  }
  private async reviewItems(
    id: string,
    accountId: string,
    automaticClassification = false,
    reportType: 'account_statement' | 'settlement' | 'benefit_statement' = 'account_statement',
    availablePockets?: Awaited<ReturnType<ImportsService['pockets']>>,
  ) {
    const items = await this.repository.items(id);
    const account = await this.accounts.find(accountId);
    const history =
      automaticClassification && reportType === 'account_statement'
        ? trustedHistory(
            await this.repository.categoryHistory(accountId, reportType),
            account.institution,
          )
        : undefined;
    const signals = items.map((item) => recognizeMovement(account.institution, item));
    const normalized = items.map((item, index) => ({
      ...item,
      transactionType:
        automaticClassification && item.transactionType === 'unclassified'
          ? signals[index].transactionType
          : item.transactionType,
    }));
    const planned = await this.reconciliation.plan(
      accountId,
      reportType,
      normalized,
      account.institution as ParsedStatement['institution'],
    );
    const activeCategories = await this.categories.list();
    const workspaceDefault = activeCategories.find((c) => c.workspaceImportDefault)?.id;
    const suggestions = await this.counterparties.suggest(
      accountId,
      reportType,
      planned.map((item, index) => ({
        ...item,
        sourceStoreId: item.metadata?.storeId,
        statementBrand: reportType === 'account_statement' ? signals[index].brand : undefined,
        statementParty: reportType === 'account_statement' ? signals[index].party : undefined,
      })),
    );
    const pockets =
      reportType === 'account_statement' &&
      planned.some((item) => item.transactionType === 'transfer')
        ? (availablePockets ?? (await this.pockets(accountId)))
        : [];
    return planned.map(({ pocketReferenceDecision, ...item }, index) => {
      const movement =
        reportType === 'account_statement'
          ? pocketMovement(account.institution, item.transactionType, item.description)
          : undefined;
      const eligible = movement && item.action === 'create' && !item.refundOfId && !item.cardId;
      const pocketId = eligible
        ? item.pocketId === undefined
          ? (matchPocket(pockets, movement) ?? (movement.recognized ? null : undefined))
          : item.pocketId
        : undefined;
      const pocketReferenceKey = manualBalanceReferenceKey(
        pockets.find((pocket) => pocket.id === pocketId)?.balanceBasis,
        item.transactionDate,
      );
      const pocketReferenceCovered =
        pocketReferenceDecision?.key === pocketReferenceKey
          ? pocketReferenceDecision?.covered
          : undefined;
      const signal = signals[index];
      const suggestion = suggestions[index];
      const recognized: { categoryId?: string | null } =
        item.refundOfId || item.refundItemId || item.cardId || item.transactionType === 'transfer'
          ? {}
          : {
              ...suggestion,
              ...(item.categoryChoiceExplicit && !item.categoryId
                ? { categoryId: null, classificationRuleId: null }
                : {}),
            };
      let categoryOrigin: import('../../../core/integration/index.js').CategoryOrigin | null =
        item.categoryChoiceExplicit ? 'manual' : suggestion.classificationRuleId ? 'rule' : null;
      const learned = history?.(item.description);
      if (
        learned?.categoryId &&
        learned.type === item.transactionType &&
        item.action === 'create' &&
        !item.categoryChoiceExplicit &&
        !item.categoryId &&
        !recognized.categoryId &&
        !item.cardId &&
        !item.refundOfId &&
        !item.refundItemId &&
        activeCategories.some(
          (c) => c.id === learned.categoryId && !c.archived && c.type === item.transactionType,
        )
      ) {
        recognized.categoryId = learned.categoryId;
        categoryOrigin = 'history';
      }
      if (
        !item.categoryChoiceExplicit &&
        !item.categoryId &&
        !recognized.categoryId &&
        !item.cardId &&
        !item.refundOfId &&
        !item.refundItemId &&
        item.action === 'create' &&
        item.transactionType === signal.transactionType
      ) {
        for (const name of signal.categories) {
          const matches = activeCategories.filter(
            (c) =>
              !c.archived &&
              c.type === item.transactionType &&
              normalize(c.name) === normalize(name),
          );
          if (matches.length === 1) {
            recognized.categoryId = matches[0].id;
            categoryOrigin = 'bank';
            break;
          }
          if (matches.length > 1) break;
        }
      }
      const possibleTransfer =
        learned?.type === 'transfer' &&
        signal.kind === 'pix' &&
        !item.categoryChoiceExplicit &&
        !item.categoryId &&
        !recognized.categoryId &&
        !item.cardId &&
        !item.refundOfId &&
        item.action === 'create' &&
        item.transactionType !== 'transfer';
      const candidate =
        item.transactionType === 'income'
          ? account.defaultIncomeCategoryId
          : item.transactionType === 'expense'
            ? account.defaultExpenseCategoryId
            : null;
      const accountDefault = activeCategories.some(
        (c) => c.id === candidate && !c.archived && c.type === item.transactionType,
      )
        ? candidate
        : null;
      const spaceFallback =
        item.transactionType === 'expense' && item.action === 'create' ? workspaceDefault : null;
      const fallback =
        !item.categoryChoiceExplicit &&
        !item.categoryId &&
        !recognized.categoryId &&
        !item.cardId &&
        !item.refundOfId &&
        !item.refundItemId
          ? (spaceFallback ?? accountDefault)
          : null;
      return {
        counterpartyId: null,
        classificationRuleId: null,
        ...item,
        ...recognized,
        categoryOrigin:
          possibleTransfer || item.cardId || item.refundOfId || item.refundItemId
            ? null
            : fallback
              ? ('default' as const)
              : categoryOrigin,
        ...(possibleTransfer
          ? {
              transactionType: 'unclassified' as const,
              categoryId: null,
              actionReason: 'Pix semelhante a transferências neutras anteriores. Confira o tipo.',
            }
          : {}),
        pocketId,
        pocketReferenceKey,
        pocketReferenceCovered,
        pocketMovement: !!eligible && (movement.recognized || pockets.length > 0),
        ...(fallback && !possibleTransfer
          ? {
              categoryId: fallback,
              categoryExplanation: spaceFallback
                ? 'Categoria padrão de gastos'
                : 'Categoria padrão da conta',
            }
          : {}),
      };
    });
  }

  async monthClosure(
    id: string,
    month: string,
    token?: string,
    coverage?: { fullMonthConfirmed?: boolean; coverageStart?: string; coverageEnd?: string },
  ) {
    const first = await this.get(id);
    const account = await this.accounts.find(first.account_id, !!token);
    const batch = await this.get(id, !!token);
    this.assertConsumerStatement(batch.report_type);
    const draft = batch.status === 'draft';
    if (draft) this.assertDraft(batch);
    if (
      (!draft && batch.status !== 'confirmed') ||
      account.archived ||
      account.parentAccountId ||
      (batch.report_type !== 'account_statement' &&
        (draft || batch.report_type !== 'benefit_statement')) ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)
    )
      throw new ConflictException('Escolha um extrato bancário de uma conta ativa.');
    const currentMonth = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date());
    if (month >= currentMonth)
      throw new ConflictException('Aguarde o fim do mês para fechar o extrato.');
    const raw = await this.repository.items(id);
    if (!raw.length || raw.some((i) => !i.transactionDate.startsWith(month + '-') || !i.amount))
      throw new ConflictException(
        'Use um extrato com movimentos de um único mês e sem linhas zeradas.',
      );
    if (draft && (batch.opening_balance_minor == null || batch.closing_balance_minor == null))
      throw new ConflictException(
        'O fechamento exige saldo inicial e final no arquivo. Use a importação comum.',
      );
    const initial = BigInt(batch.opening_balance_minor ?? 0);
    let balance = initial;
    const keys = new Set<string>();
    for (const item of raw) {
      balance += BigInt(item.amount);
      if (
        batch.opening_balance_minor != null &&
        item.balanceAfter !== null &&
        BigInt(item.balanceAfter) !== balance
      )
        throw new ConflictException(
          'Saldo divergente na linha ' + item.sourceRow + '. Confira o extrato.',
        );
      const source = importSourceEvidence(
        item,
        batch.report_type,
        account.institution as ParsedStatement['institution'],
      );
      if (source) {
        const key = sourceEvidenceKey(source);
        if (keys.has(key))
          throw new ConflictException(
            'O arquivo contém operações bancárias repetidas. Confira o extrato.',
          );
        keys.add(key);
      }
    }
    if (
      batch.opening_balance_minor != null &&
      batch.closing_balance_minor != null &&
      balance !== BigInt(batch.closing_balance_minor)
    )
      throw new ConflictException('As movimentações não conferem com o saldo final do arquivo.');
    const reviewed = await this.reviewItems(id, account.id, true, batch.report_type);
    const intent = new Map(reviewed.map((i) => [i.id, i]));
    const items = raw.map((i) => {
      const planned = intent.get(i.id)!;
      return {
        ...i,
        transactionType: planned.refundOfId
          ? i.amount > 0
            ? ('income' as const)
            : ('expense' as const)
          : planned.transactionType,
        linkedTransactionId: i.linkedTransactionId ?? planned.linkedTransactionId,
      };
    });
    const previous = await this.repository.closedBatch(account.id, month);
    const rows = await this.repository.monthMovements(account.id, month, !!token);
    const { matches, missing, extra } = compareStatement(items, rows, account.institution, id);
    const neutral = matches.filter((m) => m.neutral).map((m) => m.row.id);
    const byItem = new Map(matches.map((m) => [m.item.id, m]));
    const refunds = uniqueRefundPairs(
      items,
      (i) =>
        i.transactionType === (i.amount > 0 ? 'income' : 'expense') && !i.cardId && !i.pocketId,
      account.institution,
    ).filter(({ purchaseId, refund }) => {
      const purchase = byItem.get(purchaseId),
        credit = byItem.get(refund.id);
      return (
        !purchase?.neutral &&
        !purchase?.row.protected &&
        !credit?.row.protected &&
        !credit?.row.explicit &&
        !refund.categoryChoiceExplicit &&
        !refund.confirmNew &&
        (!purchase || purchase.row.type === (refund.amount > 0 ? 'expense' : 'income')) &&
        (!credit || credit.row.type === (refund.amount > 0 ? 'income' : 'expense'))
      );
    });
    const paired = new Set(refunds.map((p) => p.refund.id));
    const describe = (r: { date: string; description: string; amount: number }) => ({
      date: r.date,
      description: r.description,
      amount: r.amount,
    });
    const unresolved = missing.filter((i) => {
      const r = intent.get(i.id)!;
      return (
        i.transactionType === 'unclassified' ||
        i.cardId ||
        i.pocketId ||
        r.pocketId ||
        i.refundOfId ||
        r.rememberCategory ||
        r.rememberCounterparty ||
        r.counterpartyName ||
        (!paired.has(i.id) &&
          (r.refundOfId ||
            r.refundItemId ||
            r.action === 'review' ||
            r.action === 'ignore' ||
            r.action === 'recorded' ||
            r.action === 'reconcile' ||
            recognizeMovement(account.institution, i).kind === 'cardPayment'))
      );
    });
    const protectedChanges = matches.filter((m) => m.corrected && m.row.protected);
    const changes = matches.filter((m) => m.corrected && !m.row.protected);
    const itemDetails = (i: { transactionDate: string; description: string; amount: number }) => ({
      date: i.transactionDate,
      description: i.description,
      amount: i.amount,
    });
    const result = {
      token: createHash('sha256')
        .update(
          JSON.stringify([
            id,
            batch.version,
            month,
            previous,
            rows.map((r) => [r.id, r.version, r.protected]),
            matches.map((m) => [m.item.id, m.row.id]),
            neutral,
            refunds,
            changes.map((m) => m.row.id),
            reviewed.map((i) => [
              i.id,
              i.transactionType,
              i.counterpartyId,
              i.categoryId,
              i.pocketId,
              i.action,
              i.refundOfId,
            ]),
          ]),
        )
        .digest('hex'),
      corrections: changes.map((m) => ({ ...itemDetails(m.item), previous: describe(m.row) })),
      replacesPrevious: !!previous && previous !== id,
      netMovement: Number(balance - initial),
      kept: matches.length - changes.length - protectedChanges.length,
      neutral: neutral.length,
      refunds: refunds.length,
      annul: extra.filter((r) => !r.protected).map(describe),
      blocked: [
        ...protectedChanges.map((m) => itemDetails(m.item)),
        ...extra.filter((r) => r.protected).map(describe),
        ...unresolved.map(itemDetails),
      ],
      missing: missing.filter((i) => !unresolved.includes(i)).map(itemDetails),
    };
    if (!token) return result;
    if (result.token !== token)
      throw new ConflictException('O extrato mudou. Confira a prévia novamente.');
    if (result.blocked.length)
      throw new ConflictException('Resolva os vínculos e movimentos ausentes antes de fechar.');
    if (coverage?.fullMonthConfirmed !== true)
      throw new ConflictException('Confirme que o extrato cobre o mês inteiro.');
    if (result.annul.length || coverage.coverageStart || coverage.coverageEnd) {
      const [year, number] = month.split('-').map(Number);
      const end = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
      if (coverage.coverageStart !== month + '-01' || coverage.coverageEnd !== end)
        throw new ConflictException(
          'Período incompleto. Importe normalmente sem fechar o mês ou envie o extrato mensal completo.',
        );
    }
    await this.repository.runTransactionAction('statement_import_confirmed', async () => {
      if (previous) await this.repository.releaseMonth(previous);
      if (draft) await this.repository.applyAutomaticTypes(id, reviewed);
      const ids = new Map(matches.map((m) => [m.item.id, m.row.id]));
      for (const change of changes)
        await this.repository.correctStatementMovement(change.row.id, change.item);
      for (const { item, row } of matches) {
        const source = intent.get(item.id)!.sourceEvidence;
        if (source && (draft || row.amount !== item.amount || row.date !== item.transactionDate))
          await this.ledger.recordEvidence(row.id, account.id, source);
        if (draft || item.linkedTransactionId !== row.id)
          await this.reconciliation.link(id, item.id, row.id, source);
      }
      for (const item of missing) {
        const proposed = intent.get(item.id)!;
        const created = await this.ledger.create(
          {
            accountId: account.id,
            transactionDate: item.transactionDate,
            amount: item.amount,
            description: item.description,
            transactionType: item.transactionType,
            categoryId: proposed.categoryId,
            categoryOrigin: proposed.categoryOrigin,
            classificationRuleId: proposed.classificationRuleId,
            counterpartyId: proposed.counterpartyId,
            sourceKind: batch.report_type,
            sourceOperationId: item.sourceOperationId,
            importBatchId: id,
            categoryChoiceExplicit: item.categoryChoiceExplicit,
            deferBalanceRefresh: true,
          },
          true,
        );
        ids.set(item.id, created.id);
        const evidence = importSourceEvidence(
          item,
          batch.report_type,
          account.institution as ParsedStatement['institution'],
        );
        if (evidence) await this.ledger.recordEvidence(created.id, account.id, evidence);
        await this.reconciliation.link(id, item.id, created.id, evidence);
      }
      for (const pair of refunds)
        await this.ledger.attachRefund(ids.get(pair.refund.id)!, ids.get(pair.purchaseId)!);
      if (draft) await this.repository.mark(id, 'confirmed');
      await this.repository.closeMonth(
        id,
        month,
        [...ids.values()],
        neutral,
        extra.map((r) => r.id),
      );
      const final = await this.repository.monthMovements(account.id, month, false);
      const finalById = new Map(final.map((r) => [r.id, r]));
      if (
        final.length !== items.length ||
        items.some((i) => {
          const row = finalById.get(ids.get(i.id)!);
          return (
            !row ||
            row.date !== i.transactionDate ||
            row.amount !== i.amount ||
            row.description !== i.description
          );
        })
      )
        throw new ConflictException(
          'O mês não confere com o extrato. Nenhuma alteração foi aplicada.',
        );
    });
    await this.balanceBasis.considerStatement(account.id, id);
    await this.balanceBasis.refresh(account.id);
    return result;
  }
  async reopenMonth(id: string, version: number) {
    const first = await this.get(id);
    await this.accounts.find(first.account_id, true);
    const batch = await this.get(id, true);
    requireVersion(batch.version, version);
    if (!batch.closed_month) throw new ConflictException('Este extrato não está fechado.');
    await this.repository.runTransactionAction('statement_import_confirmed', () =>
      this.repository.releaseMonth(id),
    );
    return { id, status: 'confirmed' };
  }
  async preview(id: string) {
    const b = await this.get(id);
    const pockets = b.report_type === 'account_statement' ? await this.pockets(b.account_id) : [];
    const items = await this.reviewItems(
      id,
      b.account_id,
      b.report_type === 'account_statement' && b.status === 'draft',
      b.report_type,
      pockets,
    );
    if (b.status === 'confirmed') for (const item of items) item.duplicateLocked = false;
    const account = await this.accounts.find(b.account_id);
    const statementStartDate = items.reduce<string | null>(
      (date, item) => (!date || item.transactionDate < date ? item.transactionDate : date),
      null,
    );
    const recordedOpeningBalance =
      account.openingBalance +
      (statementStartDate
        ? await this.ledgerReads.balanceBefore(account.id, statementStartDate)
        : 0);
    const openingMismatch =
      b.opening_balance_minor !== null &&
      recordedOpeningBalance !== Number(b.opening_balance_minor);
    const previousImports = statementStartDate
      ? await this.repository.previousImports(account.id, statementStartDate, id)
      : [];
    return {
      closedMonth: b.closed_month ? isoDate(b.closed_month).slice(0, 7) : null,
      annulled: b.status === 'confirmed' ? await this.repository.annulled(id) : [],
      pockets,
      balanceBasis: account.balanceBasis,
      willInitializeOpening:
        b.status === 'draft' &&
        account.balanceBasis?.kind === 'unknown' &&
        b.opening_balance_minor !== null,
      canAdjustOpeningPosition: false,
      openingDifference:
        b.opening_balance_minor === null
          ? null
          : Number(b.opening_balance_minor) - recordedOpeningBalance,
      previousImports,
      canReprocess: b.report_type !== 'settlement' && ['draft', 'history'].includes(b.status),
      sourceFormat: mercadoPagoSourceFormat(b.mapper_version),
      reconciliationCapability:
        b.report_type === 'account_statement' &&
        b.opening_balance_minor !== null &&
        b.closing_balance_minor !== null &&
        items.every((item) => item.balanceAfter !== null)
          ? 'running_balance'
          : 'partial',
      institution: account.institution,
      reportType: b.report_type,
      canIntegrate: b.report_type !== 'settlement',
      accountOpeningDate: account.openingDate,
      statementStartDate,
      openingDateMismatch: !!statementStartDate && statementStartDate < account.openingDate,
      recordedOpeningBalance,
      openingMismatch,
      id: b.id,
      accountId: b.account_id,
      fileName: b.file_name,
      status: b.status,
      version: b.version,
      openingBalance: b.opening_balance_minor === null ? null : Number(b.opening_balance_minor),
      closingBalance: b.closing_balance_minor === null ? null : Number(b.closing_balance_minor),
      expiresAt: b.expires_at,
      items,
    };
  }
  async upload(accountId: string, buffer: Buffer, fileName: string, statement: ParsedStatement) {
    const account = await this.accounts.find(accountId, true);
    if (account.parentAccountId)
      throw new UnprocessableEntityException(
        'Importe o extrato pela conta bancária vinculada ao cofrinho.',
      );
    if (
      (statement.reportType === 'benefit_statement') !== (account.institution === 'alelo') ||
      !['alelo', 'mercado_pago', 'banco_do_brasil', 'c6'].includes(account.institution) ||
      (account.institution === 'banco_do_brasil') !==
        (statement.institution === 'banco_do_brasil') ||
      (account.institution === 'c6') !== (statement.institution === 'c6')
    )
      throw new UnprocessableEntityException('O arquivo não corresponde à instituição da conta.');
    if (account.institution === 'alelo' && account.type !== 'benefit_food')
      throw new UnprocessableEntityException(
        'Este modelo é Alelo Alimentação. Selecione uma conta de Alimentação.',
      );
    const hash = createHash('sha256').update(buffer).digest('hex');
    const existing = await this.repository.sameFile(accountId, hash);
    if (existing) return this.preview(existing.id);

    const id = await this.repository.create(
      accountId,
      hash,
      fileName,
      statementMapperVersion(statement),
      statement,
    );
    const entries = mapInstitutionStatement(statement);
    for (const entry of entries) await this.repository.addItem(id, entry, false);
    return this.preview(id);
  }
  async review(id: string, itemId: string, input: ReviewItemDto, version: string) {
    const batch = await this.get(id, true);
    this.assertDraft(batch);
    requireVersion(batch.version, version);
    const items = await this.reviewItems(
      id,
      batch.account_id,
      batch.report_type === 'account_statement',
      batch.report_type,
    );
    const item = items.find((i) => i.id === itemId);
    if (!item) throw new NotFoundException('Linha não encontrada.');
    if (input.linkedTransactionId && !item.candidateIds.includes(input.linkedTransactionId))
      throw new UnprocessableEntityException('Escolha um movimento compatível desta conta.');
    if (item.duplicateLocked)
      throw new ConflictException(
        'Esta duplicata foi excluída automaticamente e não pode ser selecionada.',
      );
    if (input.refundOfId && !item.refundCandidates.some((origin) => origin.id === input.refundOfId))
      throw new UnprocessableEntityException('Escolha uma operação original válida desta conta.');
    if (
      !input.refundOfId &&
      ((input.transactionType === 'income' && item.amount < 0) ||
        (input.transactionType === 'expense' && item.amount > 0))
    )
      throw new UnprocessableEntityException('O tipo não corresponde ao sinal do valor.');
    if (input.categoryId && !input.refundOfId)
      await this.categories.validate(input.categoryId, input.transactionType);
    if (
      (input.rememberCategory || input.rememberCounterparty || input.counterpartyName) &&
      item.action !== 'create'
    )
      throw new UnprocessableEntityException(
        'Edite a relação no lançamento existente depois de conciliar.',
      );
    const selectedPocket = input.pocketId
      ? (await this.pockets(batch.account_id)).find((pocket) => pocket.id === input.pocketId)
      : undefined;
    if (
      input.pocketId &&
      (input.transactionType !== 'transfer' ||
        input.cardId ||
        input.refundOfId ||
        item.action !== 'create' ||
        !selectedPocket)
    )
      throw new UnprocessableEntityException(
        'Escolha um cofrinho desta conta para uma transferência nova.',
      );
    if (input.transactionType !== 'transfer') input.pocketId = null;
    const pocketReferenceKey = manualBalanceReferenceKey(
      selectedPocket?.balanceBasis,
      item.transactionDate,
    );
    if (
      typeof input.pocketReferenceCovered === 'boolean' &&
      (!pocketReferenceKey || input.pocketReferenceKey !== pocketReferenceKey)
    )
      throw new ConflictException('A referência do cofrinho mudou. Confira o saldo na revisão.');
    const pocketReferenceCovered =
      input.pocketReferenceCovered ??
      (input.pocketId === item.pocketId ? item.pocketReferenceCovered : undefined);
    if (input.cardId) {
      if (
        !this.cardPayments ||
        !input.cardBillMonth ||
        input.refundOfId ||
        input.transactionType !== 'expense' ||
        input.categoryId ||
        !['create', 'reconcile'].includes(item.action)
      )
        throw new UnprocessableEntityException(
          'Escolha um débito novo ou conciliável e uma fatura para o pagamento.',
        );
      await this.cardPayments.validateImportedPayment(
        input.cardId,
        input.cardBillMonth,
        batch.account_id,
        item.amount,
      );
      input.rememberCategory = false;
    } else if (input.cardBillMonth)
      throw new UnprocessableEntityException('Escolha o cartão da fatura.');
    await this.repository.updateItem(id, itemId, {
      ...input,
      categoryId:
        input.categoryId !== undefined
          ? input.categoryId
          : item.categoryChoiceExplicit && item.transactionType === input.transactionType
            ? item.categoryId
            : null,
      categoryChoiceExplicit:
        input.categoryId !== undefined ||
        (!!item.categoryChoiceExplicit && item.transactionType === input.transactionType),
      pocketReferenceDecision:
        pocketReferenceKey && typeof pocketReferenceCovered === 'boolean'
          ? { key: pocketReferenceKey, covered: pocketReferenceCovered }
          : null,
    });
    return this.preview(id);
  }
  async classify(id: string, version: number) {
    const batch = await this.get(id, true);
    this.assertDraft(batch);
    requireVersion(batch.version, version);
    await this.repository.applyAutomaticTypes(
      id,
      await this.reviewItems(
        id,
        batch.account_id,
        batch.report_type === 'account_statement',
        batch.report_type,
      ),
    );
    await this.repository.advanceVersion(id);
    return this.preview(id);
  }
  async bulkReview(id: string, input: import('../dto/import.dto.js').BulkReviewDto) {
    const batch = await this.get(id, true);
    this.assertDraft(batch);
    requireVersion(batch.version, input.version);
    if (
      !input.itemIds.length ||
      input.itemIds.length > 100 ||
      new Set(input.itemIds).size !== input.itemIds.length
    )
      throw new UnprocessableEntityException('Seleção de movimentos inválida.');
    const preview = await this.preview(id);
    const targets = input.itemIds.map((key) => preview.items.find((item) => item.id === key));
    if (
      targets.some(
        (item) => !item || item.duplicateLocked || item.action !== 'create' || item.refundOfId,
      )
    )
      throw new ConflictException('O lote deve conter apenas movimentos novos e editáveis.');
    let category: import('../../../core/integration/index.js').CategoryResource | undefined;
    if (input.action === 'category') {
      category = (await this.categories.list()).find((item) => item.id === input.categoryId);
      if (!category || targets.some((item) => item!.transactionType !== category!.type))
        throw new UnprocessableEntityException(
          'A categoria deve corresponder ao tipo de todos os movimentos do lote.',
        );
    } else if (typeof input.selected !== 'boolean')
      throw new UnprocessableEntityException('Informe se os movimentos devem ser selecionados.');
    for (const item of targets)
      await this.repository.updateItem(id, item!.id, {
        ...item!,
        categoryId: item!.categoryChoiceExplicit ? item!.categoryId : null,
        selected: input.action === 'selection' ? input.selected! : item!.selected,
        ...(category
          ? {
              categoryChoiceExplicit: true,
              categoryId: category.id,
              cardId: null,
              cardBillMonth: null,
              rememberCategory: false,
            }
          : {}),
      });
    return this.preview(id);
  }
  async confirm(id: string, version: number, key: string) {
    return this.repository.runTransactionAction('statement_import_confirmed', async () => {
      return this.receipts.execute('import-confirm', key, { id, version }, async () => {
        const first = await this.get(id);
        const accountBefore = await this.accounts.find(first.account_id, true);
        const batch = await this.get(id, true);
        if (batch.status === 'confirmed') return { id, status: 'confirmed' };
        this.assertDraft(batch);
        requireVersion(batch.version, version);
        const preview = await this.preview(id);
        const selected = preview.items.filter((i) => i.selected);
        const skippedDuplicates = preview.items.filter((i) => i.duplicateLocked).length;
        const creating = selected.filter((item) => item.action === 'create');
        for (const month of new Set(creating.map((item) => item.transactionDate.slice(0, 7)))) {
          if (await this.repository.closedBatch(batch.account_id, month))
            throw new ConflictException(
              'Mês fechado. Reabra o extrato anterior no histórico antes de integrar as alterações.',
            );
        }
        if (selected.some((item) => item.action === 'review'))
          throw new ConflictException('Resolva as pendências de conciliação antes de confirmar.');
        if (!selected.length && !skippedDuplicates)
          throw new UnprocessableEntityException('Selecione ao menos um movimento.');
        if (
          creating.some(
            (item) => item.pocketReferenceKey && item.pocketReferenceCovered === undefined,
          )
        )
          throw new UnprocessableEntityException(
            'Indique na revisão se o movimento já está no saldo de referência do cofrinho.',
          );
        if (creating.some((i) => i.transactionType === 'unclassified'))
          throw new UnprocessableEntityException(
            'Classifique os movimentos novos antes de confirmar.',
          );
        await this.repository.applyAutomaticTypes(id, preview.items);
        const createdIds = new Map<string, string>();
        for (const item of preview.items.filter(
          (item) => item.selected || item.action === 'recorded',
        )) {
          if (item.linkedTransactionId) {
            if (item.refundOfId)
              await this.ledger.attachRefund(item.linkedTransactionId, item.refundOfId);
            if (item.originalSource)
              await this.ledger.recordEvidence(
                item.linkedTransactionId,
                batch.account_id,
                item.originalSource,
              );
            if (item.sourceEvidence)
              await this.ledger.recordEvidence(
                item.linkedTransactionId,
                batch.account_id,
                item.sourceEvidence,
              );
            if (item.cardId && item.cardBillMonth) {
              if (!this.cardPayments)
                throw new ConflictException('O vínculo de fatura está indisponível.');
              await this.cardPayments.linkImportedPayment(
                item.cardId,
                item.cardBillMonth,
                item.linkedTransactionId,
                item.id,
              );
            }
            await this.reconciliation.link(
              id,
              item.id,
              item.linkedTransactionId,
              item.sourceEvidence,
            );
            continue;
          }
          const input = {
            accountId: batch.account_id,
            deferBalanceRefresh: true,
            sourceKind: batch.report_type as
              'account_statement' | 'settlement' | 'benefit_statement',
            sourceStoreId: item.metadata?.storeId,
            counterpartyName: item.counterpartyName ?? undefined,
            rememberCategory: item.cardId ? false : item.rememberCategory,
            rememberCounterparty: item.rememberCounterparty,
            counterpartyId: item.counterpartyId ?? undefined,
            classificationRuleId: item.classificationRuleId,
            categoryOrigin: item.categoryOrigin,
            categoryChoiceExplicit: item.categoryChoiceExplicit,
            categoryId: item.cardId ? null : item.categoryId,
            refundOfId: item.refundOfId,
            transactionDate: item.transactionDate,
            description: item.description,
            amount: item.amount,
            transactionType: item.transactionType,
            sourceOperationId: item.sourceOperationId,
            importBatchId: id,
            sourceRow: item.sourceRow,
          };
          let created: { id: string };
          if (item.pocketId) {
            if (!this.ledger.createImportedPocketTransfer)
              throw new ConflictException('O vínculo de cofrinho está indisponível.');
            const reference =
              item.pocketReferenceKey && typeof item.pocketReferenceCovered === 'boolean'
                ? { key: item.pocketReferenceKey, covered: item.pocketReferenceCovered }
                : undefined;
            created = await this.ledger.createImportedPocketTransfer(
              input,
              item.pocketId,
              reference,
            );
            const movement = pocketMovement(
              accountBefore.institution,
              item.transactionType,
              item.description,
            );
            if (movement?.alias)
              await this.accounts.rememberPocketAlias?.(item.pocketId, movement.alias);
          } else created = await this.ledger.create(input, true);
          createdIds.set(item.id, created.id);
          if (item.sourceEvidence)
            await this.ledger.recordEvidence(created.id, batch.account_id, item.sourceEvidence);
          if (item.cardId && item.cardBillMonth) {
            if (!this.cardPayments)
              throw new ConflictException('O vínculo de fatura está indisponível.');
            await this.cardPayments.linkImportedPayment(
              item.cardId,
              item.cardBillMonth,
              created.id,
              item.id,
            );
          }
          await this.reconciliation.link(id, item.id, created.id, item.sourceEvidence);
        }
        for (const item of creating) {
          if (!item.refundItemId) continue;
          const purchase = createdIds.get(item.refundItemId),
            credit = createdIds.get(item.id);
          if (!purchase || !credit)
            throw new ConflictException('Confira a compra antes de vincular o reembolso.');
          await this.ledger.attachRefund(credit, purchase);
        }
        // Rebase once after all rows/evidence are written, under the existing account lock.
        await this.balanceBasis.refresh(
          batch.account_id,
          creating.some(
            (item) => item.transactionDate === accountBefore.balanceBasis?.referenceDate,
          )
            ? accountBefore.balanceBasis?.referenceDate
            : undefined,
        );
        const affectedPockets = new Set(
          creating.flatMap((item) => (item.pocketId ? [item.pocketId] : [])),
        );
        for (const pocketId of affectedPockets) await this.balanceBasis.refresh(pocketId);
        await this.repository.mark(id, 'confirmed');
        const balanceBasisResult = await this.balanceBasis.considerStatement(batch.account_id, id);
        return {
          id,
          status: 'confirmed',
          balanceBasis: balanceBasisResult,
          balanceBefore: accountBefore.balance,
          balanceAfter: (await this.accounts.find(batch.account_id)).balance,
          referenceStatus: balanceBasisResult.status,
          count: creating.length,
          reconciled: selected.length - creating.length,
          skippedDuplicates,
        };
      });
    });
  }
  async retainHistory(id: string, version: number) {
    const batch = await this.get(id, true);
    if (batch.status === 'history') return this.preview(id);
    if (batch.status !== 'draft')
      throw new ConflictException('Somente um extrato em revisão pode ser salvo para consulta.');
    if (!batch.history_saved_at) this.assertDraft(batch);
    requireVersion(batch.version, version);
    await this.repository.retainHistory(id);
    return this.preview(id);
  }
  async reopenHistory(id: string, version: number) {
    const batch = await this.get(id, true);
    requireVersion(batch.version, version);
    if (batch.status !== 'history')
      throw new ConflictException('Somente um extrato salvo para consulta pode voltar à revisão.');
    await this.repository.reopenHistory(id);
    return this.preview(id);
  }
  async reverse(id: string, version: string) {
    return this.repository.runTransactionAction('statement_import_reversed', async () => {
      const initial = await this.get(id);
      await this.accounts.find(initial.account_id, true);
      const batch = await this.get(id, true);
      requireVersion(batch.version, version);
      if (batch.status !== 'confirmed')
        throw new ConflictException('Somente uma importação confirmada pode ser desfeita.');
      if (batch.closed_month)
        throw new ConflictException('Reabra o mês antes de desfazer a importação.');
      await this.ledger.reverseBatch(id);
      await this.ledger.removeBatchEvidence(id);
      await this.repository.mark(id, 'reversed');
      await this.balanceBasis.removeStatement(batch.account_id, id);
      await this.balanceBasis.refresh(batch.account_id);
      return { id, status: 'reversed' };
    });
  }
}
