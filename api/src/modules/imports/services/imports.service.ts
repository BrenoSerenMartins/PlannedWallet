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
import {
  classifyMercadoPagoMovement,
  mercadoPagoSourceFormat,
} from '../mappers/mercado-pago/statement.mapper.js';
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
    const normalized = items.map((item) => ({
      ...item,
      transactionType:
        automaticClassification && item.transactionType === 'unclassified'
          ? classifyMercadoPagoMovement(item)
          : item.transactionType,
    }));
    const account = await this.accounts.find(accountId);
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
      planned.map((item) => ({ ...item, sourceStoreId: item.metadata?.storeId })),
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
          ? matchPocket(pockets, movement)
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
      const recognized: { categoryId?: string | null } =
        item.refundOfId || item.cardId
          ? {}
          : {
              ...suggestions[index],
              ...(item.categoryChoiceExplicit && !item.categoryId
                ? { categoryId: null, classificationRuleId: null }
                : {}),
            };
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
        !item.refundOfId
          ? (spaceFallback ?? accountDefault)
          : null;
      return {
        counterpartyId: null,
        classificationRuleId: null,
        ...item,
        ...recognized,
        pocketId,
        pocketReferenceKey,
        pocketReferenceCovered,
        pocketMovement: !!eligible && (movement.recognized || pockets.length > 0),
        ...(fallback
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
      categoryChoiceExplicit: input.categoryId !== undefined,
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
        selected: input.action === 'selection' ? input.selected! : item!.selected,
        ...(category
          ? { categoryId: category.id, cardId: null, cardBillMonth: null, rememberCategory: false }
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
        if (selected.some((item) => item.action === 'review'))
          throw new ConflictException('Resolva as pendências de conciliação antes de confirmar.');
        if (!selected.length && !skippedDuplicates)
          throw new UnprocessableEntityException('Selecione ao menos um movimento.');
        if (
          creating.some(
            (item) =>
              item.pocketId === undefined &&
              item.pocketMovement &&
              pocketMovement(accountBefore.institution, item.transactionType, item.description)
                ?.recognized,
          )
        )
          throw new UnprocessableEntityException(
            'Escolha o cofrinho ou mantenha a movimentação neutra na revisão.',
          );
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
      await this.ledger.reverseBatch(id);
      await this.ledger.removeBatchEvidence(id);
      await this.repository.mark(id, 'reversed');
      await this.balanceBasis.removeStatement(batch.account_id, id);
      await this.balanceBasis.refresh(batch.account_id);
      return { id, status: 'reversed' };
    });
  }
}
