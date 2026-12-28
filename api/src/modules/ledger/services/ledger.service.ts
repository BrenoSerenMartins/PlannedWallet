import { manualBalanceReferenceKey } from '../../../core/integration/balance-basis.js';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  type ManagedKind,
  ACCOUNT_BALANCE_BASIS,
  type AccountBalanceBasis,
  COUNTERPARTY_RULES,
  type CounterpartyRules,
  ACCOUNT_READS,
  CATEGORY_READS,
  type AccountReads,
  type CategoryReads,
  type TransactionInput,
  type LedgerWrites,
  type LedgerReads,
} from '../../../core/integration/index.js';
import { dateOnly, exactAmount, requireVersion } from '../../../core/rest/index.js';
import { LedgerRepository, type LedgerFilter } from '../repositories/ledger.repository.js';
import { IdempotencyService } from './idempotency.service.js';
import type { LinkPocketDto, TransferDto } from '../dto/transaction.dto.js';
@Injectable()
export class LedgerService implements LedgerWrites, LedgerReads {
  constructor(
    @Inject(LedgerRepository) private readonly repository: LedgerRepository,
    @Inject(ACCOUNT_READS) private readonly accounts: AccountReads,
    @Inject(CATEGORY_READS) private readonly categories: CategoryReads,
    @Inject(IdempotencyService) private readonly receipts: IdempotencyService,
    @Inject(COUNTERPARTY_RULES) private readonly counterparties: CounterpartyRules,
    @Inject(ACCOUNT_BALANCE_BASIS) private readonly balanceBasis: AccountBalanceBasis,
  ) {}
  async setManagedCategory(ids: string[], categoryId: string | null, kind: ManagedKind) {
    for (const entry of await this.managedEntries(ids)) {
      await this.accounts.find(entry.accountId, true);
      if (entry.managedKind !== kind) throw new ConflictException('Movimento de outro módulo.');
      if (categoryId) await this.categories.validate(categoryId, entry.transactionType);
    }
    await this.repository.setManagedCategory(ids, categoryId, kind);
  }
  managedEntries(ids: string[]) {
    return this.repository.managedEntries(ids);
  }
  managedCandidates(accountId: string, from: string, to: string, direction: 'income' | 'expense') {
    return this.repository.managedCandidates(accountId, from, to, direction);
  }
  claimEntry(id: string, purpose: 'commitment' | ManagedKind, ownerKey: string) {
    return this.repository.claimEntry(id, purpose, ownerKey);
  }
  releaseEntry(id: string, ownerKey: string) {
    return this.repository.releaseEntry(id, ownerKey);
  }
  postManaged(input: TransactionInput, kind: ManagedKind) {
    return this.create({ ...input, managedKind: kind }, true);
  }
  reverseManaged(id: string, version: number, kind: ManagedKind) {
    return this.reverse(id, String(version), kind);
  }
  async transferManaged(input: {
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    date: string;
    description: string;
    kind: ManagedKind;
    existingDebitId?: string;
    existingVersion?: number;
    existingCreditId?: string;
    existingCreditVersion?: number;
    ownerKey: string;
  }) {
    return this.repository.runTransactionAction('transfer_recorded', async () => {
      if (input.fromAccountId === input.toAccountId || input.amount <= 0)
        throw new UnprocessableEntityException('Escolha contas diferentes e um valor positivo.');
      exactAmount(input.amount);
      dateOnly(input.date);
      for (const id of [input.fromAccountId, input.toAccountId].sort())
        await this.accounts.find(id, true);
      const from = await this.accounts.find(input.fromAccountId);
      const to = await this.accounts.find(input.toAccountId);
      const ordinary = (type: string) =>
        !['benefit_food', 'benefit_meal', 'credit_card', 'investment'].includes(type);
      if (
        input.kind === 'card'
          ? !ordinary(from.type) || to.type !== 'credit_card'
          : !(
              (ordinary(from.type) && to.type === 'investment') ||
              (from.type === 'investment' && ordinary(to.type))
            )
      )
        throw new UnprocessableEntityException('Contas incompatíveis com esta movimentação.');
      const group = await this.repository.createTransferGroup();
      const common = {
        transactionDate: input.date,
        description: input.description,
        transactionType: 'transfer' as const,
        transferGroupId: group,
        managedKind: input.kind,
      };
      const debitInput = { ...common, accountId: from.id, amount: -input.amount };
      const creditInput = { ...common, accountId: to.id, amount: input.amount };
      await this.validate(debitInput);
      await this.validate(creditInput);
      let debitId = input.existingDebitId;
      if (debitId) {
        const current = await this.find(debitId, true);
        requireVersion(current.version, input.existingVersion);
        if (
          current.accountId !== from.id ||
          current.amount !== -input.amount ||
          current.transactionDate !== input.date ||
          !['expense', 'transfer', 'unclassified'].includes(current.transactionType) ||
          current.refundOfId ||
          current.balanceAdjustment ||
          current.transferGroupId ||
          current.managedKind ||
          (await this.repository.refundedAmount(current.id)) > 0
        )
          throw new ConflictException('Escolha uma saída livre da mesma conta, data e valor.');
        await this.claimEntry(debitId, input.kind, input.ownerKey);
        await this.repository.convertManagedDebit(debitId, group, input.kind);
      } else debitId = (await this.repository.insert(debitInput)).id;
      let credit = input.existingCreditId;
      if (credit) {
        if (input.existingDebitId)
          throw new ConflictException('Vincule somente uma ponta existente.');
        const current = await this.find(credit, true);
        requireVersion(current.version, input.existingCreditVersion);
        if (
          current.accountId !== to.id ||
          current.amount !== input.amount ||
          current.transactionDate !== input.date ||
          !['income', 'transfer'].includes(current.transactionType) ||
          current.refundOfId ||
          current.balanceAdjustment ||
          current.transferGroupId ||
          current.managedKind ||
          (await this.repository.refundedAmount(current.id)) > 0
        )
          throw new ConflictException('Escolha uma entrada livre da mesma conta, data e valor.');
        await this.claimEntry(credit, input.kind, input.ownerKey);
        await this.repository.convertManagedDebit(credit, group, input.kind);
      } else credit = (await this.repository.insert(creditInput)).id;
      for (const id of [from.id, to.id].sort()) await this.balanceBasis.refresh(id);
      return { debitId: debitId!, creditId: credit! };
    });
  }
  async detachManagedTransfer(
    debitId: string,
    creditId: string,
    ownerKey: string,
    kind: ManagedKind = 'card',
    preserve: 'debit' | 'credit' = 'debit',
    originalDebit?: { transactionType: string; categoryId: string | null } | null,
  ) {
    const debit = await this.find(debitId);
    const credit = await this.find(creditId);
    for (const id of [debit.accountId, credit.accountId].sort()) await this.accounts.find(id, true);
    if (
      debit.managedKind !== kind ||
      credit.managedKind !== kind ||
      !debit.transferGroupId ||
      debit.transferGroupId !== credit.transferGroupId ||
      debit.amount + credit.amount !== 0
    )
      throw new ConflictException('O pagamento mudou. Revise antes de desvincular.');
    const kept = preserve === 'debit' ? debit : credit;
    const removed = preserve === 'debit' ? credit : debit;
    await this.repository.detachManagedDebit(kept.id, preserve === 'debit' ? originalDebit : null);
    await this.repository.reverse(removed.id);
    await this.releaseEntry(kept.id, ownerKey);
    await this.balanceBasis.refresh(removed.accountId);
  }
  async tagManagedIncome(id: string, version: number, ownerKey: string) {
    const initial = await this.find(id);
    await this.accounts.find(initial.accountId, true);
    const entry = await this.find(id, true);
    requireVersion(entry.version, version);
    if (
      entry.managedKind ||
      entry.transactionType !== 'income' ||
      entry.amount <= 0 ||
      entry.refundOfId ||
      entry.transferGroupId ||
      entry.balanceAdjustment
    )
      throw new ConflictException('Escolha um recebimento livre de outros vínculos.');
    await this.claimEntry(id, 'investment', ownerKey);
    await this.repository.setManagedKind(id, 'investment');
  }
  async untagManagedIncome(id: string, ownerKey: string) {
    const entry = (await this.managedEntries([id!]))[0];
    if (entry) {
      await this.accounts.find(entry.accountId, true);
      if (entry.managedKind !== 'investment')
        throw new ConflictException('O recebimento foi alterado.');
      await this.repository.setManagedKind(id, null);
    }
    await this.releaseEntry(id, ownerKey);
  }
  commitmentEntries(ids: string[]) {
    return this.repository.commitmentEntries(ids);
  }
  commitmentCandidates(accountId: string, from: string, to: string) {
    return this.repository.commitmentCandidates(accountId, from, to);
  }
  exportRecords() {
    return this.repository.exportRecords();
  }
  async restoreRecords(
    records: import('../../../core/integration/index.js').BackupTransaction[],
    accounts: Map<string, string>,
    categories: Map<string, string>,
    identities?: { agents: Map<string, string>; rules: Map<string, string> },
  ) {
    const groups = new Map<string, string>();
    const restoredIds = new Map<string, string>();
    records = records.filter((entry) => !entry.balanceAdjustment);
    for (const entry of [
      ...records.filter((entry) => !entry.refundOfId),
      ...records.filter((entry) => entry.refundOfId),
    ]) {
      let transferGroupId: string | undefined;
      if (entry.transferGroupId) {
        if (!groups.has(entry.transferGroupId))
          groups.set(entry.transferGroupId, await this.repository.createTransferGroup());
        transferGroupId = groups.get(entry.transferGroupId);
      }
      const restored = await this.create(
        {
          ...entry,
          counterpartyId: entry.counterpartyId
            ? identities?.agents.get(entry.counterpartyId)
            : null,
          classificationRuleId: entry.classificationRuleId
            ? identities?.rules.get(entry.classificationRuleId)
            : null,
          importBatchId: undefined,
          sourceRow: undefined,
          refundOfId: entry.refundOfId ? restoredIds.get(entry.refundOfId) : null,
          accountId: accounts.get(entry.accountId)!,
          categoryId: entry.categoryId ? categories.get(entry.categoryId) : null,
          transferGroupId,
        },
        true,
        false,
      );
      restoredIds.set(entry.id, restored.id);
      for (const evidence of entry.sourceEvidence ?? [])
        await this.repository.recordEvidence(restored.id, accounts.get(entry.accountId)!, evidence);
    }
    return restoredIds;
  }

  async recordEvidence(
    transactionId: string,
    accountId: string,
    evidence: import('../../../core/integration/index.js').SourceEvidence,
  ) {
    await this.repository.recordEvidence(transactionId, accountId, evidence);
    const entry = await this.find(transactionId);
    let counterpartyId = entry.counterpartyId;
    if (!counterpartyId && (evidence.description || evidence.storeId)) {
      const [suggestion] = await this.counterparties.suggest(accountId, evidence.reportType, [
        {
          ...entry,
          counterpartyId: undefined,
          description: evidence.description ?? entry.description,
          sourceStoreId: evidence.storeId,
        },
      ]);
      counterpartyId = suggestion.counterpartyId;
      if (counterpartyId) await this.repository.bindCounterparty(transactionId, counterpartyId);
    }
    if (counterpartyId)
      for (const source of await this.repository.evidence(transactionId)) {
        if (source.description || source.storeId)
          await this.counterparties.observe(
            counterpartyId,
            accountId,
            source.reportType,
            source.description ?? '',
            source.storeId,
          );
      }
    if (counterpartyId) await this.applyRememberedRule({ ...entry, counterpartyId });
  }
  async applyCounterpartyRelation(accountId: string, counterpartyId: string) {
    const account = await this.accounts.find(accountId, true);
    const state = await this.counterparties.snapshot();
    if (
      account.archived ||
      !state.agents.some((agent) => agent.id === counterpartyId && agent.enabled)
    )
      throw new UnprocessableEntityException(
        'Escolha uma pessoa ou estabelecimento e uma conta ativos.',
      );
    const linked = await this.repository.applyCounterpartyRelation(accountId, counterpartyId);
    let categorized = 0;
    for (const rule of state.rules.filter(
      (rule) =>
        rule.counterpartyId === counterpartyId && rule.accountId === accountId && rule.enabled,
    )) {
      // Archived categories do not block learning a person's identity.
      const categories = await this.categories.list();
      if (
        !categories.some(
          (category) =>
            category.id === rule.categoryId &&
            !category.archived &&
            category.type === rule.transactionType,
        )
      )
        continue;
      categorized += (await this.repository.applyClassificationRule(rule)).updated;
    }
    return { linked, categorized };
  }
  previewClassificationRule(rule: import('../../../core/integration/index.js').RulePreview) {
    return this.repository.classificationImpact(rule);
  }
  async applyClassificationRule(ruleId: string) {
    const state = await this.counterparties.snapshot();
    const rule = state.rules.find((rule) => rule.id === ruleId);
    if (
      !rule ||
      !rule.enabled ||
      !state.agents.some((agent) => agent.id === rule.counterpartyId && agent.enabled)
    )
      return { updated: 0 };
    const account = await this.accounts.find(rule.accountId, true);
    if (account.archived) return { updated: 0 };
    await this.categories.validate(rule.categoryId, rule.transactionType);
    return this.repository.applyClassificationRule(rule);
  }
  private async applyRememberedRule(input: TransactionInput) {
    const rule = (await this.counterparties.snapshot()).rules.find(
      (rule) =>
        rule.counterpartyId === input.counterpartyId &&
        rule.accountId === input.accountId &&
        rule.transactionType === input.transactionType,
    );
    if (rule) await this.applyClassificationRule(rule.id);
  }
  list(filter: LedgerFilter) {
    return this.repository.list(filter);
  }
  balanceBefore(accountId: string, date: string) {
    return this.repository.balanceBefore(accountId, date);
  }
  planningActuals(
    from: string,
    to: string,
    scope: 'all' | 'cash' | 'benefits' = 'all',
    excludeCards = false,
  ) {
    return this.repository.planningActuals(from, to, scope, excludeCards);
  }
  budgetActivities(periods: { from: string; to: string }[]) {
    return this.repository.budgetActivities(periods);
  }
  budgetActivity(from: string, to: string) {
    return this.repository.budgetActivity(from, to);
  }
  monthlySummary(from: string, to: string) {
    return this.repository.monthlySummary(from, to);
  }
  summary(from: string, to: string) {
    return this.repository.summary(from, to);
  }
  async find(id: string, lock = false) {
    const entry = await this.repository.find(id, lock);
    if (!entry) throw new NotFoundException('Lançamento não encontrado.');
    return entry;
  }
  async validate(input: TransactionInput) {
    const account = await this.accounts.find(input.accountId, true);
    if (
      ['credit_card', 'investment'].includes(account.type) &&
      input.managedKind !== (account.type === 'credit_card' ? 'card' : 'investment')
    )
      throw new ConflictException(
        'Use o módulo de cartões ou investimentos para movimentar esta posição.',
      );
    dateOnly(input.transactionDate);
    exactAmount(input.amount);
    if (account.archived)
      throw new UnprocessableEntityException('Não é possível lançar em uma conta arquivada.');
    if (!input.amount || !input.description.trim())
      throw new UnprocessableEntityException('Informe valor e descrição.');
    if (input.refundOfId) await this.validateRefund(input);
    else if (
      (input.transactionType === 'income' && input.amount < 0) ||
      (input.transactionType === 'expense' && input.amount > 0)
    )
      throw new UnprocessableEntityException('Valor incompatível com o tipo do lançamento.');
    if (input.categoryId && !input.refundOfId)
      await this.categories.validate(input.categoryId, input.transactionType);
  }
  async attachRefund(transactionId: string, refundOfId: string) {
    return this.repository.runTransactionAction('refund_recorded', async () => {
      const entry = await this.find(transactionId);
      await this.accounts.find(entry.accountId, true);
      const current = await this.find(transactionId, true);
      if (current.managedKind)
        throw new ConflictException('Use o módulo responsável para registrar o estorno.');
      if (current.refundOfId === refundOfId) return;
      if (
        current.refundOfId ||
        current.balanceAdjustment ||
        current.transferGroupId ||
        (await this.repository.refundedAmount(current.id)) > 0
      )
        throw new ConflictException(
          'Este lançamento já possui um vínculo financeiro incompatível.',
        );
      const original = await this.find(refundOfId, true);
      await this.validateRefund({
        ...current,
        refundOfId,
        transactionType: original.transactionType,
        categoryId: original.categoryId,
      });
      await this.repository.attachRefund(current.id, original);
    });
  }
  private async validateRefund(input: TransactionInput) {
    const original = await this.find(input.refundOfId!, true);
    if (
      original.accountId !== input.accountId ||
      original.refundOfId ||
      original.balanceAdjustment ||
      !['income', 'expense'].includes(original.transactionType) ||
      input.transactionType !== original.transactionType ||
      input.categoryId !== original.categoryId ||
      input.amount * original.amount >= 0 ||
      input.transactionDate < original.transactionDate
    )
      throw new UnprocessableEntityException(
        'A devolução deve corresponder à conta, categoria e natureza da operação original, com sinal oposto.',
      );
    const refunded = await this.repository.refundedAmount(original.id);
    if (refunded + Math.abs(input.amount) > Math.abs(original.amount))
      throw new ConflictException('O total devolvido excede o valor da operação original.');
  }
  async saveCardPaymentSource(input: TransactionInput, id?: string, version?: number) {
    if (id) await this.update(id, input, String(version));
    else id = (await this.create(input, false, false)).id;
    return (await this.managedEntries([id!]))[0]!;
  }
  async create(input: TransactionInput, imported = false, automatic = true) {
    return this.repository.runTransactionAction(
      input.refundOfId ? 'refund_recorded' : 'transaction_created',
      async () => {
        if (input.balanceAdjustment)
          throw new UnprocessableEntityException('Use a correção de saldo base da conta.');
        await this.accounts.find(input.accountId, true);
        const explicitCategory =
          input.categoryChoiceExplicit || (input.categoryId != null && !imported);
        const requestedCategory = input.categoryId;
        input = await this.counterparties.resolve(input, automatic);
        if (explicitCategory && requestedCategory == null)
          input = { ...input, categoryId: null, classificationRuleId: null };
        if (
          automatic &&
          !explicitCategory &&
          !input.categoryId &&
          !input.refundOfId &&
          ['income', 'expense'].includes(input.transactionType)
        ) {
          const account = await this.accounts.find(input.accountId);
          const candidate =
            input.transactionType === 'income'
              ? account.defaultIncomeCategoryId
              : account.defaultExpenseCategoryId;
          if (
            candidate &&
            (await this.categories.list()).some(
              (c) => c.id === candidate && !c.archived && c.type === input.transactionType,
            )
          )
            input = { ...input, categoryId: candidate, categoryOrigin: 'default' };
        }
        await this.validate(input);
        if (!imported && !['income', 'expense'].includes(input.transactionType))
          throw new UnprocessableEntityException('Use o fluxo de transferência.');
        const created = await this.repository.insert({
          ...input,
          categoryOrigin: explicitCategory ? 'manual' : input.categoryOrigin,
        });
        if (input.rememberCounterparty && input.counterpartyId)
          await this.applyCounterpartyRelation(input.accountId, input.counterpartyId);
        if (input.rememberCategory) await this.applyRememberedRule(input);
        if (automatic && !input.deferBalanceRefresh)
          await this.balanceBasis.refresh(
            input.accountId,
            imported ? input.transactionDate : undefined,
          );
        return input.rememberCounterparty ? this.find(created.id) : created;
      },
    );
  }
  async adjustBalance(
    accountId: string,
    input: import('../dto/balance-adjustment.dto.js').BalanceAdjustmentDto,
    key: string,
  ) {
    if (['credit_card', 'investment'].includes((await this.accounts.find(accountId)).type))
      throw new ConflictException('Ajuste esta posição pelo seu módulo.');
    return this.receipts.execute('balance-adjustment', key, { accountId, ...input }, () =>
      this.balanceBasis.correct(accountId, input),
    );
  }
  async update(id: string, input: TransactionInput, version: string) {
    return this.repository.runTransactionAction('transaction_updated', async () => {
      const original = await this.find(id);
      if (original.managedKind)
        throw new ConflictException('Edite este registro pelo módulo de cartões ou investimentos.');
      if (original.refundOfId || (await this.repository.refundedAmount(id)) > 0)
        throw new ConflictException(
          'Operações com devoluções não são editadas. Desfaça as devoluções antes de corrigir o histórico.',
        );
      if (original.balanceAdjustment)
        throw new ConflictException(
          'Correções de saldo não são editadas. Desfaça a correção e registre outra para preservar o histórico.',
        );
      await this.accounts.find(original.accountId, true);
      const current = await this.find(id, true);
      requireVersion(current.version, version);
      if (current.transferGroupId)
        throw new ConflictException('Uma transferência deve ser corrigida como um conjunto.');
      if (
        current.statementLocked &&
        (current.amount !== input.amount ||
          current.description !== input.description.trim() ||
          current.transactionDate !== input.transactionDate)
      )
        throw new ConflictException('Valor, data e descrição protegidos pelo extrato mensal.');
      if (input.accountId !== current.accountId)
        throw new ConflictException('A conta de um lançamento não pode ser substituída.');
      if (input.transactionType === 'transfer') {
        if (current.sourceKind !== 'account_statement' || input.amount !== current.amount)
          throw new UnprocessableEntityException(
            'A movimentação neutra exige uma saída ou entrada de extrato com o valor original.',
          );
        input = {
          ...input,
          categoryId: null,
          counterpartyId: null,
          classificationRuleId: null,
          categoryChoiceExplicit: true,
        };
      }
      const storeIds = new Set(
        (await this.repository.evidence(id))
          .map((source) => source.storeId)
          .filter((value): value is string => !!value),
      );
      input = await this.counterparties.resolve(
        {
          ...input,
          sourceKind: current.sourceKind,
          sourceStoreId: storeIds.size === 1 ? [...storeIds][0] : undefined,
          counterpartyId:
            input.counterpartyId === undefined ? current.counterpartyId : input.counterpartyId,
          classificationRuleId:
            input.transactionType !== 'transfer' &&
            input.categoryId === current.categoryId &&
            input.transactionType === current.transactionType &&
            (input.counterpartyId === undefined || input.counterpartyId === current.counterpartyId)
              ? current.classificationRuleId
              : null,
        },
        false,
      );
      await this.validate(input);
      const updated = await this.repository.update(id, {
        ...input,
        categoryChoiceExplicit:
          input.categoryChoiceExplicit ??
          (input.categoryId !== current.categoryId || current.categoryChoiceExplicit),
      });
      if (!updated) throw new NotFoundException('Lançamento não encontrado.');
      if ((input.rememberCategory || input.rememberCounterparty) && input.counterpartyId)
        for (const source of await this.repository.evidence(id))
          if (source.description || source.storeId)
            await this.counterparties.observe(
              input.counterpartyId,
              input.accountId,
              source.reportType,
              source.description ?? '',
              source.storeId,
            );
      if (input.rememberCounterparty && input.counterpartyId)
        await this.applyCounterpartyRelation(input.accountId, input.counterpartyId);
      if (input.rememberCategory) await this.applyRememberedRule(input);
      await this.balanceBasis.refresh(input.accountId);
      return input.rememberCounterparty ? this.find(updated.id) : updated;
    });
  }
  async reverse(id: string, version: string, kind?: ManagedKind) {
    const current = await this.find(id);
    return this.repository.runTransactionAction(
      current.transferGroupId ? 'transfer_reversed' : 'transaction_reversed',
      async () => {
        if (current.managedKind && current.managedKind !== kind)
          throw new ConflictException(
            'Desfaça este registro pelo módulo de cartões ou investimentos.',
          );
        const accountIds = current.transferGroupId
          ? await this.repository.transferAccounts(current.transferGroupId)
          : [current.accountId];
        for (const accountId of accountIds.sort()) await this.accounts.find(accountId, true);
        const latest = await this.find(id, true);
        requireVersion(latest.version, version);
        if (latest.statementLocked)
          throw new ConflictException('Reabra o mês em Importações antes de desfazer.');
        if ((await this.repository.refundedAmount(id)) > 0)
          throw new ConflictException('Desfaça as devoluções antes da operação original.');
        await this.repository.reverse(id, latest.transferGroupId);
        for (const accountId of accountIds) await this.balanceBasis.refresh(accountId);
        return { id, status: 'reversed' };
      },
    );
  }
  async transfer(input: TransferDto, key: string) {
    return this.repository.runTransactionAction('transfer_recorded', async () => {
      return this.receipts.execute('transfer', key, input, async () => {
        if (input.fromAccountId === input.toAccountId)
          throw new UnprocessableEntityException('Escolha duas contas diferentes.');
        for (const id of [input.fromAccountId, input.toAccountId].sort())
          await this.accounts.find(id, true);
        const group = await this.repository.createTransferGroup();
        const common = {
          transactionDate: input.transactionDate,
          description: input.description,
          transactionType: 'transfer' as const,
          transferGroupId: group,
        };
        await this.validate({ ...common, accountId: input.fromAccountId, amount: -input.amount });
        await this.validate({ ...common, accountId: input.toAccountId, amount: input.amount });
        const from = await this.repository.insert({
          ...common,
          accountId: input.fromAccountId,
          amount: -input.amount,
        });
        const to = await this.repository.insert({
          ...common,
          accountId: input.toAccountId,
          amount: input.amount,
        });
        await this.balanceBasis.refresh(input.fromAccountId);
        await this.balanceBasis.refresh(input.toAccountId);
        return { id: group, from, to };
      });
    });
  }
  async linkPocket(id: string, input: LinkPocketDto, version: string, key: string) {
    return this.repository.runTransactionAction('transfer_recorded', () =>
      this.receipts.execute('transfer.link-pocket', key, { id, input, version }, async () => {
        const original = await this.find(id);
        const account = await this.accounts.find(original.accountId, true);
        const pocket = await this.accounts.find(input.pocketId, true);
        const bank = await this.find(id, true);
        requireVersion(bank.version, version);
        requireVersion(pocket.version, input.pocketVersion);
        if (
          bank.transactionType !== 'transfer' ||
          bank.transferGroupId ||
          bank.managedKind ||
          bank.refundOfId ||
          bank.balanceAdjustment ||
          (await this.repository.refundedAmount(id)) > 0
        )
          throw new ConflictException('Escolha uma transferência neutra sem contraparte.');
        if (account.archived || pocket.parentAccountId !== account.id || pocket.archived)
          throw new UnprocessableEntityException('Escolha um cofrinho ativo desta conta.');
        const basis = pocket.balanceBasis;
        const sameDay = basis?.kind === 'manual' && basis.referenceDate === bank.transactionDate;
        if (input.coveredOnReferenceDate && !sameDay)
          throw new ConflictException(
            'A referência do cofrinho mudou. Confira o saldo antes de vincular.',
          );

        const groupId = await this.repository.createTransferGroup();
        await this.repository.attachPocketGroup(id, groupId);
        await this.create(
          {
            accountId: pocket.id,
            transactionDate: bank.transactionDate,
            description: bank.description,
            amount: -bank.amount,
            transactionType: 'transfer',
            transferGroupId: groupId,
            balanceBasisIncluded: input.coveredOnReferenceDate,
            deferBalanceRefresh: true,
          },
          true,
          false,
        );
        await this.balanceBasis.refresh(pocket.id);
        return this.find(id);
      }),
    );
  }

  async createImportedPocketTransfer(
    input: TransactionInput,
    pocketId: string,
    reference?: { key: string; covered: boolean },
  ) {
    return this.repository.runTransactionAction('transfer_recorded', async () => {
      const pocket = await this.accounts.find(pocketId, true);
      if (
        pocket.parentAccountId !== input.accountId ||
        pocket.archived ||
        !input.importBatchId ||
        input.transactionType !== 'transfer'
      )
        throw new UnprocessableEntityException('Escolha um cofrinho ativo desta conta.');
      if (manualBalanceReferenceKey(pocket.balanceBasis, input.transactionDate) !== reference?.key)
        throw new ConflictException('A referência do cofrinho mudou. Confira o saldo na revisão.');
      const transferGroupId = await this.repository.createTransferGroup(true);
      const bank = await this.create(
        {
          ...input,
          categoryId: null,
          counterpartyId: null,
          classificationRuleId: null,
          rememberCategory: false,
          rememberCounterparty: false,
          transferGroupId,
        },
        true,
        false,
      );
      await this.create(
        {
          accountId: pocket.id,
          transactionDate: input.transactionDate,
          description: input.description,
          amount: -input.amount,
          transactionType: 'transfer',
          transferGroupId,
          importBatchId: input.importBatchId,
          balanceBasisIncluded: reference?.covered,
          deferBalanceRefresh: true,
        },
        true,
        false,
      );
      return bank;
    });
  }
  removeBatchEvidence(batchId: string) {
    return this.repository.removeBatchEvidence(batchId);
  }
  async reverseBatch(batchId: string) {
    return this.repository.runTransactionAction('statement_import_reversed', async () => {
      const entries = await this.repository.batchEntries(batchId);
      if (entries.some((e) => e.version !== 1 || (e.transfer_group_id && !e.pocket_import)))
        throw new ConflictException(
          'Existem lançamentos alterados. Resolva as alterações antes de desfazer.',
        );
      await this.repository.reverseBatch(batchId);
      for (const accountId of new Set(
        entries.filter((e) => e.pocket_import).map((e) => e.account_id),
      ))
        await this.balanceBasis.refresh(accountId);
    });
  }
}
