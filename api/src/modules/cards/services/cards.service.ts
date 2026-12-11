import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ACCOUNT_READS,
  CATEGORY_READS,
  MANAGED_ACCOUNTS,
  MANAGED_LEDGER,
  COMMAND_RECEIPTS,
  type AccountReads,
  type CategoryReads,
  type ManagedAccounts,
  type ManagedLedger,
  type CommandReceipts,
  type CreditCard,
  type CardsSnapshot,
  type CardForecast,
  type ManagedBackup,
} from '../../../core/integration/index.js';
import { dateOnly, exactAmount, requireVersion } from '../../../core/rest/index.js';
import { CardsRepository } from '../repositories/cards.repository.js';
import type {
  SaveCardDto,
  CardPurchaseDto,
  CardPaymentDto,
  CardTransactionPaymentDto,
  CardRecurringDto,
  CardRefundDto,
} from '../dto/cards.dto.js';
import {
  billCalendar,
  firstBillMonth,
  financeToday,
  shiftCardMonth,
  splitInstallments,
  cardDay,
  validCardMonth,
} from './card-calendar.js';
const manualBillAdjustment = 'Ajuste manual da fatura';
const sum = (values: number[]) => exactAmount(Number(values.reduce((a, b) => a + BigInt(b), 0n)));
@Injectable()
export class CardsService implements CardForecast, ManagedBackup<CardsSnapshot> {
  constructor(
    @Inject(CardsRepository) private readonly repo: CardsRepository,
    @Inject(ACCOUNT_READS) private readonly accounts: AccountReads,
    @Inject(CATEGORY_READS) private readonly categories: CategoryReads,
    @Inject(MANAGED_ACCOUNTS) private readonly managed: ManagedAccounts,
    @Inject(MANAGED_LEDGER) private readonly ledger: ManagedLedger,
    @Inject(COMMAND_RECEIPTS) private readonly receipts: CommandReceipts,
  ) {}
  private async card(id: string) {
    const row = (await this.repo.snapshot()).cards.find((r) => r.id === id);
    if (!row) throw new NotFoundException('Cartão não encontrado.');
    return row;
  }
  private async ordinary(id: string) {
    const a = await this.accounts.find(id);
    if (
      a.archived ||
      ['benefit_food', 'benefit_meal', 'credit_card', 'investment'].includes(a.type)
    )
      throw new UnprocessableEntityException(
        'Escolha uma conta de dinheiro ou reserva para o pagamento.',
      );
    return a;
  }
  async create(input: SaveCardDto, key: string) {
    return this.receipts.execute('card.create', key, input, async () => {
      if (input.paymentAccountId) await this.ordinary(input.paymentAccountId);
      if (!input.name.trim()) throw new UnprocessableEntityException('Informe um nome.');
      await this.repo.lock();
      if ((await this.repo.snapshot()).cards.length >= 100)
        throw new ConflictException('Limite de 100 cartões por espaço.');
      const account = await this.managed.createManaged(input.name, 'credit_card');
      const card = {
        id: randomUUID(),
        accountId: account.id,
        ...input,
        paymentAccountId: input.paymentAccountId ?? null,
        name: input.name.trim(),
        archived: false,
        version: 1,
      };
      await this.repo.saveCard(card);
      await this.repo.registerPaymentCounterparty(card.id, card.name);
      return card;
    });
  }
  async update(id: string, input: SaveCardDto, version: string) {
    const initial = await this.card(id);
    await this.accounts.find(initial.accountId, true);
    await this.repo.lock();
    const card = await this.card(id);
    requireVersion(card.version, version);
    if (input.paymentAccountId) await this.ordinary(input.paymentAccountId);
    if (!input.name.trim()) throw new UnprocessableEntityException('Informe um nome.');
    if (input.archived && (await this.accounts.find(card.accountId)).balance !== 0)
      throw new ConflictException('Quite a dívida ou utilize o crédito antes de arquivar.');
    await this.repo.update({
      ...card,
      ...input,
      paymentAccountId: input.paymentAccountId ?? null,
      name: input.name.trim(),
    });
    return this.card(id);
  }
  async remove(id: string, version: string, key: string) {
    return this.receipts.execute('card.remove', key, { id, version }, async () => {
      const initial = await this.card(id);
      const snapshot = await this.repo.snapshot();
      const paymentDebits = snapshot.payments.flatMap((payment) =>
        payment.cardId === id && !payment.voided && payment.debitId ? [payment.debitId] : [],
      );
      const debits = await this.ledger.managedEntries(paymentDebits);
      for (const accountId of [
        ...new Set([initial.accountId, ...debits.map((entry) => entry.accountId)]),
      ].sort())
        await this.accounts.find(accountId, true);
      await this.repo.lock();
      requireVersion((await this.card(id)).version, version);
      const { data, live } = await this.calculated();
      for (const payment of data.payments.filter((item) => item.cardId === id && !item.voided)) {
        if (
          !payment.debitId ||
          !payment.creditId ||
          !live.has(payment.debitId) ||
          !live.has(payment.creditId)
        )
          throw new ConflictException('Revise o vínculo de pagamento antes de excluir o cartão.');
        await this.ledger.detachManagedTransfer(
          payment.debitId,
          payment.creditId,
          payment.id,
          'card',
          'debit',
          payment.originalDebit ?? { transactionType: 'expense', categoryId: null },
        );
      }
      const entries = data.entries.filter((entry) => entry.cardId === id);
      entries.sort((a, b) => Number(b.kind === 'refund') - Number(a.kind === 'refund'));
      for (const row of entries) {
        const entry = row.transactionId ? live.get(row.transactionId) : undefined;
        if (entry) await this.ledger.reverseManaged(entry.id, entry.version, 'card');
      }
      await this.repo.removeCard(id, initial.accountId);
      return { id };
    });
  }
  private async ensureBill(card: CreditCard, month: string) {
    validCardMonth(month);
    const existing = (await this.repo.snapshot()).bills.find(
      (b) => b.cardId === card.id && b.month === month,
    );
    if (existing) return existing;
    const bill = {
      id: randomUUID(),
      cardId: card.id,
      month,
      ...billCalendar(month, card.closingDay, card.dueDay),
    };
    await this.repo.saveBill(bill);
    return bill;
  }
  private async lockedCard(id: string, version: string) {
    const initial = await this.card(id);
    await this.accounts.find(initial.accountId, true);
    await this.repo.lock();
    const card = await this.card(id);
    requireVersion(card.version, version);
    if (card.archived)
      throw new ConflictException('Reative o cartão antes de registrar novos movimentos.');
    return card;
  }
  async purchase(
    id: string,
    input: CardPurchaseDto,
    version: string,
    key: string,
    firstRecordedInstallment = 1,
  ) {
    return this.receipts.execute('card.purchase', key, { id, input, version }, async () => {
      const card = await this.lockedCard(id, version);
      dateOnly(input.purchaseDate);
      if (input.purchaseDate > financeToday() || input.purchaseDate < '1900-01-01')
        throw new UnprocessableEntityException('Informe a data de uma compra já realizada.');
      if (!input.description.trim()) throw new UnprocessableEntityException('Informe a descrição.');
      if (input.categoryId) await this.categories.validate(input.categoryId, 'expense');
      const first = input.firstBillMonth
        ? validCardMonth(input.firstBillMonth)
        : firstBillMonth(input.purchaseDate, card.closingDay, card.dueDay);
      if (
        !Number.isInteger(firstRecordedInstallment) ||
        firstRecordedInstallment < 1 ||
        firstRecordedInstallment > input.installments
      )
        throw new UnprocessableEntityException('Parcela inicial de importação inválida.');
      const firstRecordedMonth = shiftCardMonth(first, firstRecordedInstallment - 1);
      if (firstRecordedMonth < input.purchaseDate.slice(0, 7))
        throw new UnprocessableEntityException(
          'A primeira fatura não pode anteceder o mês da compra.',
        );
      const amounts = splitInstallments(input.amount, input.installments);
      shiftCardMonth(first, input.installments - 1);
      const purchase = {
        id: randomUUID(),
        cardId: id,
        categoryId: input.categoryId ?? null,
        description: input.description.trim(),
        purchaseDate: input.purchaseDate,
        amount: input.amount,
        installments: input.installments,
        firstBillMonth: first,
        canceled: false,
        version: 1,
      };
      await this.repo.savePurchase(purchase);
      if (input.recurringRuleId) {
        const rule = (await this.recurring(id)).find((r) => r.id === input.recurringRuleId);
        const chargeMonth = input.purchaseDate.slice(0, 7);
        if (
          !rule ||
          rule.archived ||
          input.installments !== 1 ||
          rule.amount !== input.amount ||
          chargeMonth < rule.startMonth ||
          (rule.endMonth && chargeMonth > rule.endMonth)
        )
          throw new ConflictException('A compra não corresponde à assinatura selecionada.');
        await this.repo.saveRecurringCharge(
          { id: randomUUID(), ruleId: rule.id, chargeMonth, purchaseId: purchase.id },
          this.repo.actorId,
        );
      }
      for (let i = firstRecordedInstallment - 1; i < amounts.length; i++) {
        const month = shiftCardMonth(first, i);
        const bill = await this.ensureBill(card, month);
        const description = `${purchase.description} · ${i + 1}/${amounts.length}`;
        const entry = await this.ledger.postManaged(
          {
            accountId: card.accountId,
            categoryId: purchase.categoryId,
            description,
            amount: -amounts[i],
            transactionDate: bill.dueDate,
            transactionType: 'expense',
          },
          'card',
        );
        await this.repo.saveEntry({
          id: randomUUID(),
          cardId: id,
          purchaseId: purchase.id,
          transactionId: entry.id,
          billMonth: month,
          kind: 'purchase',
          installmentNumber: i + 1,
          amount: -amounts[i],
          description,
        });
      }
      await this.repo.bump(id);
      return purchase;
    });
  }
  async applyInvoice(
    id: string,
    month: string,
    total: number,
    lines: import('../../../core/financial-files/card-invoice-reader.js').CardInvoiceLine[],
    importId: string,
    resolve: () => Promise<Array<{ purchaseId: string | null; confidence: string }>>,
    movements: import('../../../core/financial-files/card-invoice-reader.js').ParsedCardInvoice['movements'] = [],
  ) {
    let card = await this.card(id);
    card = await this.lockedCard(id, String(card.version));
    const { cards, live, data } = await this.calculated();
    const matches = await resolve();
    const currentCard = cards.find((item) => item.id === id)!;
    const replacedPurchases = new Set<string>();
    const historicalPurchases = new Set<string>();
    for (const cycle of currentCard.bills) {
      for (const row of [...cycle.entries].sort(
        (a, b) => Number(b.kind === 'refund') - Number(a.kind === 'refund'),
      )) {
        if (!row.active || !row.transactionId) continue;
        if (cycle.month < month) {
          if (row.purchaseId) historicalPurchases.add(row.purchaseId);
          continue;
        }
        const entry = live.get(row.transactionId)!;
        await this.ledger.reverseManaged(entry.id, entry.version, 'card');
        if (row.purchaseId) replacedPurchases.add(row.purchaseId);
      }
    }
    for (const purchaseId of replacedPurchases) {
      if (!historicalPurchases.has(purchaseId)) await this.repo.cancelPurchase(purchaseId);
    }

    const activeCategories = new Set((await this.categories.list()).map((category) => category.id));
    const purchasesById = new Map(data.purchases.map((purchase) => [purchase.id, purchase]));
    for (const [index, line] of lines.entries()) {
      const matchedId = matches[index].purchaseId;
      const categoryId = matchedId ? purchasesById.get(matchedId)?.categoryId : null;
      const installments = line.installmentCount ?? 1;
      const current = line.installmentNumber ?? 1;
      const firstBillMonth = shiftCardMonth(month, 1 - current);
      const amount = line.amount * installments;
      if (
        !Number.isSafeInteger(line.amount) ||
        line.amount === 0 ||
        line.description.length > 120 ||
        Math.abs(amount) > 1_000_000_000_000
      )
        throw new UnprocessableEntityException(
          'Esta fatura tem ajustes ou compras que exigem revisão manual.',
        );
      if (line.amount < 0) {
        await this.recordInvoiceAdjustment(
          card,
          month,
          line.amount,
          `Crédito da fatura · ${line.description}`,
        );
        continue;
      }
      await this.purchase(
        id,
        {
          description: line.description,
          categoryId: categoryId && activeCategories.has(categoryId) ? categoryId : undefined,
          purchaseDate: line.date,
          amount,
          installments,
          firstBillMonth,
        },
        String(card.version),
        `${importId}:${index}`,
        current,
      );
      card = await this.card(id);
    }
    const purchasesTotal = sum(lines.map((line) => line.amount));
    const balances = (await this.calculated()).cards.find((item) => item.id === id)!.bills;
    if (total !== purchasesTotal) {
      for (const earlier of balances.filter((item) => item.month < month && item.remaining > 0)) {
        await this.recordInvoiceAdjustment(
          card,
          earlier.month,
          -earlier.remaining,
          'Saldo incorporado à fatura importada',
        );
      }
    }
    const updated = (await this.calculated()).cards
      .find((item) => item.id === id)!
      .bills.find((item) => item.month === month);
    const delta =
      total - purchasesTotal + this.paymentsReportedByInvoice(updated?.payments ?? [], movements);
    if (delta)
      await this.recordInvoiceAdjustment(card, month, delta, 'Ajuste de saldo da fatura importada');
    await this.repo.bump(id);
  }

  private paymentsReportedByInvoice(
    payments: Array<{ active: boolean; paymentDate: string; amount: number }>,
    movements: Array<{ date: string; description: string; amount: number; kind?: 'payment' }>,
  ) {
    const reported = movements.filter(
      (item) => item.kind === 'payment' || /pagamento.*fatura/i.test(item.description),
    );
    let included = 0;
    for (const payment of payments) {
      if (!payment.active) continue;
      const index = reported.findIndex(
        (row) => row.date === payment.paymentDate && Math.abs(row.amount) === payment.amount,
      );
      if (index < 0) continue;
      reported.splice(index, 1);
      included += payment.amount;
    }
    return included;
  }

  async reconcileConfirmedInvoice(
    id: string,
    month: string,
    parsed: import('../../../core/financial-files/card-invoice-reader.js').ParsedCardInvoice,
  ) {
    const initial = await this.card(id);
    const card = await this.lockedCard(id, String(initial.version));
    const { cards, live } = await this.calculated();
    const bill = cards.find((item) => item.id === id)?.bills.find((item) => item.month === month);
    if (!bill) throw new NotFoundException('Ciclo da fatura importada não encontrado.');
    const purchases = sum(parsed.lines.map((line) => line.amount));
    const delta =
      parsed.total -
      purchases +
      this.paymentsReportedByInvoice(bill.payments, parsed.movements ?? []);
    const description = 'Ajuste de saldo da fatura importada';
    const adjustments = bill.entries.filter(
      (row) => row.active && row.kind === 'invoice_adjustment' && row.description === description,
    );
    if (-sum(adjustments.map((row) => row.amount)) === delta) return;
    for (const row of adjustments) {
      const entry = live.get(row.transactionId!)!;
      await this.ledger.reverseManaged(entry.id, entry.version, 'card');
    }
    if (delta) await this.recordInvoiceAdjustment(card, month, delta, description);
    await this.repo.bump(id);
  }

  async setBillTotal(id: string, month: string, total: number, version: string) {
    validCardMonth(month);
    exactAmount(total);
    if (total < 0)
      throw new UnprocessableEntityException('Informe um total maior ou igual a zero.');
    const card = await this.lockedCard(id, version);
    if ((await this.repo.importedBillKeys()).has(`${id}:${month}`))
      throw new ConflictException(
        'Esta fatura foi importada. Para corrigir o total, importe a fatura atualizada.',
      );
    const { cards, live } = await this.calculated();
    const bill = cards.find((item) => item.id === id)?.bills.find((item) => item.month === month);
    let baseTotal = bill?.total ?? 0;
    for (const row of bill?.entries ?? []) {
      if (
        !row.active ||
        row.kind !== 'invoice_adjustment' ||
        row.description !== manualBillAdjustment
      )
        continue;
      const entry = live.get(row.transactionId!)!;
      baseTotal += entry.amount;
      await this.ledger.reverseManaged(entry.id, entry.version, 'card');
    }
    const delta = exactAmount(total - baseTotal);
    if (delta) await this.recordInvoiceAdjustment(card, month, delta, manualBillAdjustment);
    await this.repo.bump(id);
    return { id, month, total };
  }

  private async recordInvoiceAdjustment(
    card: CreditCard,
    month: string,
    delta: number,
    description: string,
  ) {
    const cycle = await this.ensureBill(card, month);
    const entry = await this.ledger.postManaged(
      {
        accountId: card.accountId,
        description,
        amount: -delta,
        transactionDate: cycle.dueDate,
        transactionType: 'transfer',
      },
      'card',
    );
    await this.repo.saveEntry({
      id: randomUUID(),
      cardId: card.id,
      purchaseId: null,
      transactionId: entry.id,
      billMonth: month,
      kind: 'invoice_adjustment',
      installmentNumber: null,
      amount: -delta,
      description,
    });
  }
  async opening(id: string, month: string, amount: number, version: string, key: string) {
    return this.receipts.execute('card.opening', key, { id, month, amount, version }, async () => {
      const card = await this.lockedCard(id, version);
      exactAmount(amount);
      if (amount <= 0) throw new UnprocessableEntityException('Informe o saldo devedor.');
      const bill = await this.ensureBill(card, month);
      const transaction = await this.ledger.postManaged(
        {
          accountId: card.accountId,
          description: 'Dívida anterior do cartão',
          amount: -amount,
          transactionDate: bill.dueDate,
          transactionType: 'transfer',
        },
        'card',
      );
      await this.repo.saveEntry({
        id: randomUUID(),
        cardId: id,
        purchaseId: null,
        transactionId: transaction.id,
        billMonth: month,
        kind: 'opening',
        installmentNumber: null,
        amount: -amount,
        description: 'Dívida anterior · sem despesa nova',
      });
      await this.repo.bump(id);
      return { id, month, amount };
    });
  }
  private async calculated() {
    const data = await this.repo.snapshot();
    const ids = [
      ...data.entries.flatMap((e) => (e.transactionId ? [e.transactionId] : [])),
      ...data.payments.flatMap((p) => [p.debitId, p.creditId].filter((v): v is string => !!v)),
    ];
    const [ledgerEntries, accountList] = await Promise.all([
      this.ledger.managedEntries(ids),
      this.accounts.list(),
    ]);
    const live = new Map(ledgerEntries.map((entry) => [entry.id, entry]));
    const accounts = new Map(accountList.map((account) => [account.id, account]));
    const today = financeToday();
    const cycleKey = (row: { cardId: string; billMonth: string }) =>
      `${row.cardId}:${row.billMonth}`;
    function groupBy<T>(rows: T[], keyFor: (row: T) => string) {
      const groups = new Map<string, T[]>();
      for (const row of rows) {
        const key = keyFor(row);
        const group = groups.get(key);
        if (group) group.push(row);
        else groups.set(key, [row]);
      }
      return groups;
    }
    const entriesByCycle = groupBy(data.entries, cycleKey);
    const paymentsByCycle = groupBy(data.payments, cycleKey);
    const billsByCard = groupBy(data.bills, (bill) => bill.cardId);
    const cards = data.cards.map((card) => {
      const bills = (billsByCard.get(card.id) ?? []).sort((a, b) =>
        a.dueDate.localeCompare(b.dueDate),
      );
      const computed = bills.map((bill) => {
        const key = `${card.id}:${bill.month}`;
        const entries = (entriesByCycle.get(key) ?? []).map((e) => ({
          ...e,
          active: !!e.transactionId && live.has(e.transactionId),
        }));
        const payments = (paymentsByCycle.get(key) ?? []).map((p) => {
          const debit = p.debitId ? live.get(p.debitId) : null;
          const credit = p.creditId ? live.get(p.creditId) : null;
          const active =
            !p.voided &&
            !!debit &&
            !!credit &&
            debit.managedKind === 'card' &&
            credit.managedKind === 'card' &&
            credit.accountId === card.accountId &&
            debit.amount === -p.amount &&
            credit.amount === p.amount &&
            debit.transferGroupId !== null &&
            debit.transferGroupId === credit.transferGroupId;
          return { ...p, active };
        });
        const total = -sum(
          entries.filter((e) => e.active).map((e) => live.get(e.transactionId!)!.amount),
        );
        const paid = sum(payments.filter((p) => p.active).map((p) => p.amount));
        return {
          ...bill,
          total,
          paid,
          creditApplied: 0,
          remaining: total - paid,
          entries,
          payments,
          state: 'open' as string,
        };
      });
      let creditPool = -sum(computed.filter((b) => b.remaining < 0).map((b) => b.remaining));
      for (const bill of computed) {
        const owed = Math.max(0, bill.remaining);
        bill.creditApplied = Math.min(owed, creditPool);
        creditPool -= bill.creditApplied;
        bill.remaining = owed - bill.creditApplied;
        bill.state =
          bill.remaining === 0
            ? 'paid'
            : bill.dueDate < today
              ? 'overdue'
              : bill.closingDate <= today
                ? 'closed'
                : 'open';
      }
      const balance = accounts.get(card.accountId)?.balance ?? 0;
      return {
        ...card,
        balance,
        debt: Math.max(0, -balance),
        credit: Math.max(0, balance),
        availableLimit: Math.max(0, card.limit - Math.max(0, -balance)),
        limitExceeded: card.limit > 0 ? Math.max(0, -balance - card.limit) : 0,
        bills: computed,
      };
    });
    return { data, live, cards };
  }
  async summary(month?: string) {
    if (month) validCardMonth(month);
    const [{ cards, data }, imported] = await Promise.all([
      this.calculated(),
      this.repo.importedBillKeys(),
    ]);
    return {
      today: financeToday(),
      cards: cards.map((card) => ({
        ...card,
        bills: card.bills.map((bill) => ({
          ...bill,
          imported: imported.has(`${card.id}:${bill.month}`),
        })),
        selectedMonth: month ?? financeToday().slice(0, 7),
        purchases: data.purchases.filter((p) => p.cardId === card.id),
      })),
    };
  }
  async recurring(cardId: string) {
    await this.card(cardId);
    const data = await this.repo.snapshot();
    return data
      .recurringRules!.filter((r) => r.cardId === cardId)
      .map((r) => ({
        ...r,
        confirmedMonths: data
          .recurringCharges!.filter(
            (e) =>
              e.ruleId === r.id && data.purchases.some((p) => p.id === e.purchaseId && !p.canceled),
          )
          .map((e) => e.chargeMonth),
      }));
  }
  async saveRecurring(cardId: string, input: CardRecurringDto, id?: string, version?: string) {
    await this.repo.lock();
    const card = await this.card(cardId);
    if (card.archived) throw new ConflictException('Reative o cartão para configurar cobranças.');
    validCardMonth(input.startMonth);
    if (input.endMonth) {
      validCardMonth(input.endMonth);
      if (input.endMonth < input.startMonth)
        throw new UnprocessableEntityException('O término deve ser posterior ao início.');
    }
    if (input.categoryId) await this.categories.validate(input.categoryId, 'expense');
    const existing = id ? (await this.recurring(cardId)).find((r) => r.id === id) : null;
    if (id && !existing) throw new NotFoundException('Assinatura não encontrada.');
    if (existing) requireVersion(existing.version, version);
    const rule = {
      id: id ?? randomUUID(),
      cardId,
      name: input.name.trim(),
      amount: input.amount,
      chargeDay: input.chargeDay,
      categoryId: input.categoryId ?? null,
      startMonth: input.startMonth,
      endMonth: input.endMonth ?? null,
      archived: input.archived ?? false,
      version: existing?.version ?? 1,
    };
    await this.repo.saveRecurring(rule, this.repo.actorId);
    return (await this.recurring(cardId)).find((r) => r.id === rule.id)!;
  }
  async confirmRecurring(
    cardId: string,
    ruleId: string,
    month: string,
    version: string,
    key: string,
    purchaseId?: string,
  ) {
    return this.receipts.execute(
      'card.recurring.confirm',
      key,
      { cardId, ruleId, month, version, purchaseId },
      async () => {
        await this.lockedCard(cardId, version);
        validCardMonth(month);
        const rule = (await this.recurring(cardId)).find((r) => r.id === ruleId);
        if (
          !rule ||
          rule.archived ||
          month < rule.startMonth ||
          (rule.endMonth && month > rule.endMonth)
        )
          throw new ConflictException('Esta cobrança não está ativa no mês.');
        const data = await this.repo.snapshot();
        const previous = data.recurringCharges!.find(
          (r) => r.ruleId === ruleId && r.chargeMonth === month,
        );
        if (previous) {
          if (data.purchases.some((p) => p.id === previous.purchaseId && !p.canceled))
            return { id: previous.purchaseId };
          await this.repo.deleteRecurringCharge(previous.id);
        }
        const date = cardDay(month, rule.chargeDay);
        if (date > financeToday())
          throw new ConflictException('Confirme apenas cobranças já realizadas.');
        if (purchaseId) {
          const purchase = data.purchases.find(
            (p) => p.id === purchaseId && p.cardId === cardId && !p.canceled,
          );
          if (
            !purchase ||
            purchase.amount !== rule.amount ||
            purchase.installments !== 1 ||
            purchase.purchaseDate.slice(0, 7) !== month
          )
            throw new ConflictException('Escolha uma compra compatível deste cartão e mês.');
        } else
          purchaseId = (
            await this.purchase(
              cardId,
              {
                description: rule.name,
                purchaseDate: date,
                amount: rule.amount,
                installments: 1,
                categoryId: rule.categoryId,
              },
              version,
              key,
            )
          ).id;
        await this.repo.saveRecurringCharge(
          { id: randomUUID(), ruleId, chargeMonth: month, purchaseId },
          this.repo.actorId,
        );
        return { id: purchaseId };
      },
    );
  }
  async validateImportedPayment(id: string, month: string, accountId: string, amount: number) {
    await this.ordinary(accountId);
    const { cards } = await this.calculated();
    const card = cards.find((c) => c.id === id);
    const bill = card?.bills.find((b) => b.month === validCardMonth(month));
    if (!card || card.archived || !bill || amount >= 0 || -amount > bill.remaining)
      throw new UnprocessableEntityException(
        'Escolha uma fatura pendente compatível com este débito.',
      );
  }
  async linkImportedPayment(id: string, month: string, transactionId: string, key: string) {
    const source = (await this.ledger.managedEntries([transactionId]))[0];
    if (!source) throw new NotFoundException('Pagamento não encontrado.');
    const data = await this.repo.snapshot();
    const previous = data.payments.find((p) => p.debitId === transactionId && !p.voided);
    if (previous) {
      if (previous.cardId === id && previous.billMonth === month) return;
      throw new ConflictException('Este lançamento já está vinculado a outra fatura.');
    }
    const card = await this.card(id);
    await this.pay(
      id,
      month,
      {
        mode: 'link',
        accountId: source.accountId,
        date: source.transactionDate,
        amount: -source.amount,
        transactionId,
        transactionVersion: source.version,
      },
      String(card.version),
      key,
    );
  }
  async planningBills(month: string) {
    validCardMonth(month);
    const { cards, data } = await this.calculated();
    const result = cards.flatMap((card) =>
      card.bills
        .filter((b) => b.total > 0 || b.paid > 0 || b.remaining > 0)
        .map((b) => {
          const throughPaid = sum(
            b.payments
              .filter((p) => p.active && p.paymentDate.slice(0, 7) <= month)
              .map((p) => p.amount),
          );
          const paid = sum(
            b.payments
              .filter((p) => p.active && p.paymentDate.startsWith(month))
              .map((p) => p.amount),
          );
          const remaining = Math.max(0, b.total - b.creditApplied - throughPaid);
          return {
            cardId: card.id,
            accountId: card.accountId,
            name: card.name,
            billMonth: b.month,
            dueDate: b.dueDate,
            pendingRecurring: 0,
            amount: remaining + paid,
            paid,
            remaining,
            version: card.version,
            archived: card.archived,
          };
        }),
    );
    for (const rule of data.recurringRules ?? []) {
      const card = cards.find((c) => c.id === rule.cardId);
      if (!card || card.archived || rule.archived) continue;
      for (const offset of [0, -1, -2]) {
        if (Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) + offset < 1900 * 12 + 1)
          continue;
        const chargeMonth = shiftCardMonth(month, offset);
        if (chargeMonth < rule.startMonth || (rule.endMonth && chargeMonth > rule.endMonth))
          continue;
        const charge = data.recurringCharges?.find(
          (c) => c.ruleId === rule.id && c.chargeMonth === chargeMonth,
        );
        if (charge && data.purchases.some((p) => p.id === charge.purchaseId && !p.canceled))
          continue;
        const dueMonth = firstBillMonth(
          cardDay(chargeMonth, rule.chargeDay),
          card.closingDay,
          card.dueDay,
        );
        if (dueMonth !== month) continue;
        let row = result.find((r) => r.cardId === card.id && r.billMonth === month);
        if (!row) {
          row = {
            cardId: card.id,
            accountId: card.accountId,
            name: card.name,
            billMonth: month,
            dueDate: billCalendar(month, card.closingDay, card.dueDay).dueDate,
            pendingRecurring: 0,
            amount: 0,
            paid: 0,
            remaining: 0,
            version: card.version,
            archived: card.archived,
          };
          result.push(row);
        }
        row.amount += rule.amount;
        row.pendingRecurring += rule.amount;
      }
    }
    return result;
  }
  async payTransaction(
    id: string,
    month: string,
    input: CardTransactionPaymentDto,
    version: string,
    key: string,
  ) {
    return this.receipts.execute(
      'card.transaction-payment',
      key,
      { id, month, input, version },
      async () => {
        const card = await this.card(id);
        for (const accountId of [card.accountId, input.accountId].sort())
          await this.accounts.find(accountId, true);
        await this.ordinary(input.accountId);
        if (input.transactionId && !input.transactionVersion)
          throw new UnprocessableEntityException('Confira a versão do lançamento.');
        const original = input.transactionId
          ? (await this.ledger.managedEntries([input.transactionId]))[0]
          : undefined;
        const source = await this.ledger.saveCardPaymentSource(
          {
            accountId: input.accountId,
            amount: -input.amount,
            transactionDate: input.date,
            description: input.description,
            transactionType: 'expense',
            categoryId: null,
          },
          input.transactionId,
          input.transactionVersion,
        );
        const payment = await this.pay(
          id,
          month,
          {
            mode: 'link',
            accountId: input.accountId,
            date: input.date,
            amount: input.amount,
            transactionId: source.id,
            transactionVersion: source.version,
          },
          version,
          key,
        );
        if (original) {
          payment.originalDebit = {
            transactionType: original.transactionType,
            categoryId: original.categoryId,
          };
          await this.repo.savePaymentOrigin(payment.id, payment.originalDebit);
        }
        return payment;
      },
    );
  }
  async pendingBills(through: string) {
    const { cards } = await this.calculated();
    return cards.flatMap((card) =>
      card.bills
        .filter((b) => b.remaining > 0 && b.dueDate <= through)
        .map((b) => ({
          cardId: card.id,
          billMonth: b.month,
          accountId: card.paymentAccountId,
          description: `Fatura ${card.name} · ${b.month}`,
          dueDate: b.dueDate,
          amount: b.remaining,
        })),
    );
  }
  async candidates(id: string, accountId: string, from: string, to: string) {
    await this.card(id);
    await this.ordinary(accountId);
    dateOnly(from);
    dateOnly(to);
    if (from > to || new Date(to).getTime() - new Date(from).getTime() > 366 * 86400000)
      throw new UnprocessableEntityException('Escolha um período de até 366 dias.');
    return this.ledger.managedCandidates(accountId, from, to, 'expense');
  }
  async pay(id: string, month: string, input: CardPaymentDto, version: string, key: string) {
    return this.receipts.execute('card.payment', key, { id, month, input, version }, async () => {
      const initial = await this.card(id);
      for (const aid of [initial.accountId, input.accountId].sort())
        await this.accounts.find(aid, true);
      await this.repo.lock();
      const card = await this.card(id);
      requireVersion(card.version, version);
      await this.ordinary(input.accountId);
      dateOnly(input.date);
      if (input.date > financeToday())
        throw new UnprocessableEntityException('Registre apenas pagamentos realizados até hoje.');
      const { cards } = await this.calculated();
      const bill = cards
        .find((c) => c.id === id)!
        .bills.find((b) => b.month === validCardMonth(month));
      if (!bill || input.amount > bill.remaining || input.amount <= 0)
        throw new ConflictException(
          'O pagamento deve ser positivo e não superar o valor pendente da fatura.',
        );
      if ((input.mode === 'link') !== !!input.transactionId)
        throw new UnprocessableEntityException(
          'Confira o modo de pagamento e o lançamento escolhido.',
        );
      const original =
        input.mode === 'link' && input.transactionId
          ? (await this.ledger.managedEntries([input.transactionId]))[0]
          : undefined;
      const originalDebit = original
        ? { transactionType: original.transactionType, categoryId: original.categoryId }
        : null;
      const paymentId = randomUUID();
      const pair = await this.ledger.transferManaged({
        fromAccountId: input.accountId,
        toAccountId: card.accountId,
        amount: input.amount,
        date: input.date,
        description: `Pagamento da fatura ${card.name} · ${month}`,
        kind: 'card',
        existingDebitId: input.transactionId,
        existingVersion: input.transactionVersion,
        ownerKey: paymentId,
      });
      const payment = {
        originalDebit,
        id: paymentId,
        cardId: id,
        billMonth: month,
        ...pair,
        amount: input.amount,
        paymentDate: input.date,
        mode: input.mode,
        voided: false,
        version: 1,
      };
      await this.repo.savePayment(payment);
      await this.repo.bump(id);
      return payment;
    });
  }
  async undoPayment(id: string, paymentId: string, version: string, key: string) {
    return this.receipts.execute('card.payment.undo', key, { id, paymentId, version }, async () => {
      const state = await this.repo.snapshot();
      const payment = state.payments.find(
        (p) => p.id === paymentId && p.cardId === id && !p.voided,
      );
      if (!payment || !payment.debitId || !payment.creditId)
        throw new NotFoundException('Pagamento não encontrado.');
      const entries = await this.ledger.managedEntries([payment.debitId, payment.creditId]);
      for (const aid of [...new Set(entries.map((e) => e.accountId))].sort())
        await this.accounts.find(aid, true);
      await this.repo.lock();
      requireVersion((await this.card(id)).version, version);
      const current = (await this.repo.snapshot()).payments.find((p) => p.id === paymentId);
      if (!current || current.voided) throw new ConflictException('O pagamento já foi desfeito.');
      if (payment.mode === 'link')
        await this.ledger.detachManagedTransfer(
          payment.debitId,
          payment.creditId,
          payment.id,
          'card',
          'debit',
          payment.originalDebit,
        );
      else {
        const debit = entries.find((e) => e.id === payment.debitId);
        if (!debit) throw new ConflictException('O pagamento mudou.');
        await this.ledger.reverseManaged(debit.id, debit.version, 'card');
      }
      await this.repo.voidPayment(payment.id);
      await this.repo.bump(id);
      return { id: payment.id, mode: payment.mode };
    });
  }
  async cancelPurchase(id: string, purchaseId: string, version: string, key: string) {
    return this.receipts.execute(
      'card.purchase.cancel',
      key,
      { id, purchaseId, version },
      async () => {
        const card = await this.lockedCard(id, version);
        const { data, cards, live } = await this.calculated();
        const purchase = data.purchases.find(
          (p) => p.id === purchaseId && p.cardId === id && !p.canceled,
        );
        if (!purchase) throw new NotFoundException('Compra não encontrada.');
        const entries = data.entries.filter(
          (e) => e.purchaseId === purchaseId && e.kind === 'purchase',
        );
        if (
          cards
            .find((c) => c.id === id)!
            .bills.some((b) => b.paid > 0 && entries.some((e) => e.billMonth === b.month))
        )
          throw new ConflictException(
            'Há pagamentos nesta compra. Registre o estorno informado pelo emissor.',
          );
        for (const e of entries) {
          const entry = e.transactionId ? live.get(e.transactionId) : null;
          if (entry) await this.ledger.reverseManaged(entry.id, entry.version, 'card');
        }
        await this.repo.cancelPurchase(purchase.id);
        await this.repo.bump(card.id);
        return { id: purchase.id, status: 'canceled' };
      },
    );
  }
  async category(id: string, purchaseId: string, categoryId: string | null, version: string) {
    const card = await this.lockedCard(id, version);
    if (categoryId) await this.categories.validate(categoryId, 'expense');
    const data = await this.repo.snapshot();
    if (!data.purchases.some((p) => p.id === purchaseId && p.cardId === id && !p.canceled))
      throw new NotFoundException('Compra não encontrada.');
    await this.ledger.setManagedCategory(
      data.entries
        .filter((e) => e.purchaseId === purchaseId && e.kind === 'purchase')
        .flatMap((e) => (e.transactionId ? [e.transactionId] : [])),
      categoryId,
      'card',
    );
    await this.repo.category(purchaseId, categoryId);
    await this.repo.bump(card.id);
    return { id: purchaseId };
  }
  async refund(id: string, input: CardRefundDto, version: string, key: string) {
    return this.repo.runTransactionAction('refund_recorded', async () => {
      return this.receipts.execute('card.refund', key, { id, input, version }, async () => {
        const card = await this.lockedCard(id, version);
        const data = await this.repo.snapshot();
        const original = data.entries.find(
          (e) =>
            e.id === input.entryId && e.cardId === id && e.kind === 'purchase' && e.transactionId,
        );
        if (!original) throw new NotFoundException('Parcela não encontrada.');
        const [entry] = await this.ledger.managedEntries([original.transactionId!]);
        if (!entry) throw new ConflictException('Esta parcela foi cancelada.');
        const bill = await this.ensureBill(card, input.billMonth);
        if (bill.dueDate < entry.transactionDate)
          throw new UnprocessableEntityException(
            'O estorno deve entrar na fatura original ou em uma posterior.',
          );
        const credit = await this.ledger.postManaged(
          {
            accountId: card.accountId,
            categoryId: entry.categoryId,
            description: `Estorno · ${original.description}`,
            amount: input.amount,
            transactionDate: bill.dueDate,
            transactionType: 'expense',
            refundOfId: entry.id,
          },
          'card',
        );
        await this.repo.saveEntry({
          id: randomUUID(),
          cardId: id,
          purchaseId: original.purchaseId,
          transactionId: credit.id,
          billMonth: bill.month,
          kind: 'refund',
          installmentNumber: null,
          amount: input.amount,
          description: `Estorno · ${original.description}`,
        });
        await this.repo.bump(id);
        return { id: credit.id };
      });
    });
  }
  async cancelOpening(id: string, entryId: string, version: string, key: string) {
    return this.receipts.execute('card.opening.undo', key, { id, entryId, version }, async () => {
      await this.lockedCard(id, version);
      const { cards, data, live } = await this.calculated();
      const row = data.entries.find(
        (e) => e.id === entryId && e.cardId === id && e.kind === 'opening' && e.transactionId,
      );
      if (!row) throw new NotFoundException('Dívida anterior não encontrada.');
      const bill = cards.find((c) => c.id === id)!.bills.find((b) => b.month === row.billMonth)!;
      if (bill.paid > 0)
        throw new ConflictException('Revise os pagamentos antes de corrigir a dívida anterior.');
      const entry = live.get(row.transactionId!);
      if (!entry) throw new ConflictException('Este registro já foi desfeito.');
      await this.ledger.reverseManaged(entry.id, entry.version, 'card');
      await this.repo.bump(id);
      return { id: entryId };
    });
  }
  async cancelRefund(id: string, entryId: string, version: string, key: string) {
    return this.receipts.execute('card.refund.undo', key, { id, entryId, version }, async () => {
      await this.lockedCard(id, version);
      const row = (await this.repo.snapshot()).entries.find(
        (e) => e.id === entryId && e.cardId === id && e.kind === 'refund' && e.transactionId,
      );
      if (!row) throw new NotFoundException('Estorno não encontrado.');
      const [entry] = await this.ledger.managedEntries([row.transactionId!]);
      if (!entry) throw new ConflictException('Este estorno já foi desfeito.');
      await this.ledger.reverseManaged(entry.id, entry.version, 'card');
      await this.repo.bump(id);
      return { id: entryId };
    });
  }
  async exportManaged(): Promise<CardsSnapshot> {
    const { data, live } = await this.calculated();
    return {
      ...data,
      entries: data.entries.map((e) => ({
        ...e,
        transactionId: e.transactionId && live.has(e.transactionId) ? e.transactionId : null,
      })),
      payments: data.payments.map((p) => (p.voided ? { ...p, debitId: null, creditId: null } : p)),
    };
  }
  async restoreManaged(
    data: CardsSnapshot,
    accounts: Map<string, string>,
    categories: Map<string, string>,
    transactions: Map<string, string>,
    paymentCounterparties: { counterpartyId: string; cardId: string }[] = [],
  ) {
    await this.repo.lock();
    const cardIds = new Map(data.cards.map((c) => [c.id, randomUUID()]));
    const purchaseIds = new Map(data.purchases.map((p) => [p.id, randomUUID()]));
    for (const card of data.cards)
      await this.repo.saveCard({
        ...card,
        id: cardIds.get(card.id)!,
        accountId: accounts.get(card.accountId)!,
        paymentAccountId: card.paymentAccountId ? accounts.get(card.paymentAccountId)! : null,
        version: 1,
      });
    for (const bill of data.bills)
      await this.repo.saveBill({ ...bill, id: randomUUID(), cardId: cardIds.get(bill.cardId)! });
    for (const { counterpartyId, cardId } of paymentCounterparties)
      await this.repo.restorePaymentCounterparty(counterpartyId, cardIds.get(cardId)!);
    for (const p of data.purchases)
      await this.repo.savePurchase({
        ...p,
        id: purchaseIds.get(p.id)!,
        cardId: cardIds.get(p.cardId)!,
        categoryId: p.categoryId ? categories.get(p.categoryId)! : null,
        version: 1,
      });
    for (const e of data.entries)
      await this.repo.saveEntry({
        ...e,
        id: randomUUID(),
        cardId: cardIds.get(e.cardId)!,
        purchaseId: e.purchaseId ? purchaseIds.get(e.purchaseId)! : null,
        transactionId: e.transactionId ? transactions.get(e.transactionId)! : null,
      });
    const recurringIds = new Map((data.recurringRules ?? []).map((r) => [r.id, randomUUID()]));
    for (const r of data.recurringRules ?? [])
      await this.repo.saveRecurring(
        {
          ...r,
          id: recurringIds.get(r.id)!,
          cardId: cardIds.get(r.cardId)!,
          categoryId: r.categoryId ? categories.get(r.categoryId)! : null,
          version: 1,
        },
        this.repo.actorId,
      );
    for (const r of data.recurringCharges ?? [])
      await this.repo.saveRecurringCharge(
        {
          ...r,
          id: randomUUID(),
          ruleId: recurringIds.get(r.ruleId)!,
          purchaseId: purchaseIds.get(r.purchaseId)!,
        },
        this.repo.actorId,
      );
    for (const p of data.payments) {
      const id = randomUUID();
      const debitId = p.debitId ? transactions.get(p.debitId)! : null;
      const creditId = p.creditId ? transactions.get(p.creditId)! : null;
      await this.repo.savePayment({
        ...p,
        id,
        cardId: cardIds.get(p.cardId)!,
        originalDebit: p.originalDebit
          ? {
              ...p.originalDebit,
              categoryId: p.originalDebit.categoryId
                ? (categories.get(p.originalDebit.categoryId) ?? null)
                : null,
            }
          : null,
        debitId,
        creditId,
        version: 1,
      });
      if (!p.voided && p.mode === 'link' && debitId)
        await this.ledger.claimEntry(debitId, 'card', id);
    }
  }
}
