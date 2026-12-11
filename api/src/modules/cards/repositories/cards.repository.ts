import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';
import { isoDate } from '../../../core/rest/index.js';
import type {
  CreditCard,
  CreditCardBill,
  CardPurchase,
  CardBillEntry,
  CardPayment,
  CardsSnapshot,
  PlannedCardBill,
} from '../../../core/integration/index.js';
import type { TransactionActionType } from '../../../core/database/transaction-action.js';
type CardAmountTable =
  | 'credit_cards'
  | 'card_purchases'
  | 'card_bill_entries'
  | 'card_payments'
  | 'card_recurring_rules';

@Injectable()
export class CardsRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  runTransactionAction<T>(type: TransactionActionType, action: () => Promise<T>) {
    return this.db.runTransactionAction(type, action);
  }

  async lock() {
    await this.db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1||':cards:'||wallet.current_workspace_id()::text,0))",
      [this.db.userId],
    );
  }
  async importedBillKeys() {
    const rows = await this.db.query<{ card_id: string; bill_month: string }>(
      "SELECT card_id,bill_month FROM wallet.card_invoice_imports WHERE user_id=$1 AND workspace_id=$2 AND status='confirmed'",
      [this.db.userId, this.db.workspaceId],
    );
    return new Set(rows.map((row) => `${row.card_id}:${row.bill_month}`));
  }
  private async readAmount(entity: CardAmountTable, row: Record<string, any>) {
    const [amount] = await this.db.restoreProtectedPayload(
      entity,
      row.id,
      [Number(entity === 'credit_cards' ? row.limit_minor : row.amount_minor)],
      row.amounts_ciphertext,
    );
    return amount;
  }

  private async storeAmount(entity: CardAmountTable, id: string, amount: number) {
    return (await this.db.prepareProtectedPayload(entity, id, [amount])).ciphertext;
  }

  async snapshot(): Promise<CardsSnapshot> {
    const get = (table: string) =>
      this.db.query(`SELECT * FROM wallet.${table} WHERE user_id=$1 ORDER BY id`, [this.db.userId]);
    const [cards, bills, purchases, entries, payments] = await Promise.all(
      [
        'credit_cards',
        'credit_card_bills',
        'card_purchases',
        'card_bill_entries',
        'card_payments',
      ].map(get),
    );
    const recurringRules = await get('card_recurring_rules'),
      recurringCharges = await get('card_recurring_charges');
    return {
      recurringRules: await Promise.all(
        recurringRules.map(async (r) => ({
          id: r.id,
          cardId: r.card_id,
          name: r.name,
          amount: await this.readAmount('card_recurring_rules', r),
          categoryId: r.category_id,
          chargeDay: r.charge_day,
          startMonth: r.start_month,
          endMonth: r.end_month,
          archived: r.archived,
          version: r.version,
        })),
      ),
      recurringCharges: recurringCharges.map((r) => ({
        id: r.id,
        ruleId: r.rule_id,
        chargeMonth: r.charge_month,
        purchaseId: r.purchase_id,
      })),
      cards: await Promise.all(
        cards.map(async (r) => ({
          id: r.id,
          accountId: r.account_id,
          paymentAccountId: r.payment_account_id,
          name: r.name,
          artwork: r.artwork ?? null,
          closingDay: r.closing_day,
          dueDay: r.due_day,
          limit: await this.readAmount('credit_cards', r),
          archived: r.archived,
          version: r.version,
        })),
      ),
      bills: bills.map((r) => ({
        id: r.id,
        cardId: r.card_id,
        month: r.month,
        closingDate: isoDate(r.closing_date),
        dueDate: isoDate(r.due_date),
      })),
      purchases: await Promise.all(
        purchases.map(async (r) => ({
          id: r.id,
          cardId: r.card_id,
          categoryId: r.category_id,
          description: await this.db.restoreProtectedPayload(
            'card-purchase-description',
            r.id,
            r.description,
            r.description_ciphertext,
          ),
          purchaseDate: isoDate(r.purchase_date),
          amount: await this.readAmount('card_purchases', r),
          installments: r.installments,
          firstBillMonth: r.first_bill_month,
          canceled: r.canceled,
          version: r.version,
        })),
      ),
      entries: await Promise.all(
        entries.map(async (r) => ({
          id: r.id,
          cardId: r.card_id,
          purchaseId: r.purchase_id,
          transactionId: r.transaction_id,
          billMonth: r.bill_month,
          kind: r.kind,
          installmentNumber: r.installment_number,
          amount: await this.readAmount('card_bill_entries', r),
          description: await this.db.restoreProtectedPayload(
            'card-bill-entry-description',
            r.id,
            r.description,
            r.description_ciphertext,
          ),
        })),
      ),
      payments: await Promise.all(
        payments.map(async (r) => ({
          originalDebit: r.original_debit ?? null,
          id: r.id,
          cardId: r.card_id,
          billMonth: r.bill_month,
          debitId: r.debit_id,
          creditId: r.credit_id,
          amount: await this.readAmount('card_payments', r),
          paymentDate: isoDate(r.payment_date),
          mode: r.mode,
          voided: r.voided,
          version: r.version,
        })),
      ),
    };
  }
  private async insert(table: string, row: Record<string, unknown>) {
    const keys = ['user_id', ...Object.keys(row)];
    await this.db.query(
      `INSERT INTO wallet.${table}(${keys.join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')})`,
      [this.db.userId, ...Object.values(row)],
    );
  }
  async saveCard(r: CreditCard) {
    const ciphertext = await this.storeAmount('credit_cards', r.id, r.limit);
    return this.insert('credit_cards', {
      id: r.id,
      account_id: r.accountId,
      payment_account_id: r.paymentAccountId,
      name: r.name,
      artwork: r.artwork ?? null,
      closing_day: r.closingDay,
      due_day: r.dueDay,
      limit_minor: ciphertext ? null : r.limit,
      amounts_ciphertext: ciphertext,
      archived: r.archived,
      version: r.version,
    });
  }
  async registerPaymentCounterparty(cardId: string, name: string) {
    await this.db.query(
      'INSERT INTO wallet.counterparties(user_id,name,payment_card_id) VALUES($1,$2,$3)',
      [this.db.userId, name, cardId],
    );
  }
  async restorePaymentCounterparty(counterpartyId: string, cardId: string) {
    await this.db.query('UPDATE wallet.counterparties SET payment_card_id=$2 WHERE id=$1', [
      counterpartyId,
      cardId,
    ]);
  }
  saveBill(r: CreditCardBill) {
    return this.insert('credit_card_bills', {
      id: r.id,
      card_id: r.cardId,
      month: r.month,
      closing_date: r.closingDate,
      due_date: r.dueDate,
    });
  }
  async savePurchase(r: CardPurchase) {
    const ciphertext = await this.storeAmount('card_purchases', r.id, r.amount);
    const description = await this.db.prepareProtectedPayload(
      'card-purchase-description',
      r.id,
      r.description,
    );
    return this.insert('card_purchases', {
      id: r.id,
      card_id: r.cardId,
      category_id: r.categoryId,
      description: description.plain,
      description_ciphertext: description.ciphertext,
      purchase_date: r.purchaseDate,
      amount_minor: ciphertext ? null : r.amount,
      amounts_ciphertext: ciphertext,
      installments: r.installments,
      first_bill_month: r.firstBillMonth,
      canceled: r.canceled,
      version: r.version,
    });
  }
  async saveEntry(r: CardBillEntry) {
    const ciphertext = await this.storeAmount('card_bill_entries', r.id, r.amount);
    const description = await this.db.prepareProtectedPayload(
      'card-bill-entry-description',
      r.id,
      r.description,
    );
    return this.insert('card_bill_entries', {
      id: r.id,
      card_id: r.cardId,
      purchase_id: r.purchaseId,
      transaction_id: r.transactionId,
      bill_month: r.billMonth,
      kind: r.kind,
      installment_number: r.installmentNumber,
      amount_minor: ciphertext ? null : r.amount,
      amounts_ciphertext: ciphertext,
      description: description.plain,
      description_ciphertext: description.ciphertext,
    });
  }
  async saveRecurring(
    rule: import('../../../core/integration/index.js').CardRecurringRule,
    actor: string,
  ) {
    const ciphertext = await this.storeAmount('card_recurring_rules', rule.id, rule.amount);
    await this.db.query(
      'INSERT INTO wallet.card_recurring_rules(id,user_id,card_id,name,amount_minor,category_id,charge_day,start_month,end_month,archived,version,created_by,amounts_ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,amount_minor=EXCLUDED.amount_minor,amounts_ciphertext=EXCLUDED.amounts_ciphertext,category_id=EXCLUDED.category_id,charge_day=EXCLUDED.charge_day,start_month=EXCLUDED.start_month,end_month=EXCLUDED.end_month,archived=EXCLUDED.archived,version=wallet.card_recurring_rules.version+1',
      [
        rule.id,
        this.db.userId,
        rule.cardId,
        rule.name,
        ciphertext ? null : rule.amount,
        rule.categoryId,
        rule.chargeDay,
        rule.startMonth,
        rule.endMonth,
        rule.archived,
        rule.version,
        actor,
        ciphertext,
      ],
    );
  }
  async deleteRecurringCharge(id: string) {
    await this.db.query('DELETE FROM wallet.card_recurring_charges WHERE user_id=$1 AND id=$2', [
      this.db.userId,
      id,
    ]);
  }
  async saveRecurringCharge(
    row: import('../../../core/integration/index.js').CardRecurringCharge,
    actor: string,
  ) {
    await this.db.query(
      'INSERT INTO wallet.card_recurring_charges(id,user_id,rule_id,charge_month,purchase_id,actor_id) VALUES($1,$2,$3,$4,$5,$6)',
      [row.id, this.db.userId, row.ruleId, row.chargeMonth, row.purchaseId, actor],
    );
  }
  get actorId() {
    return this.db.actorId;
  }
  async savePaymentOrigin(
    id: string,
    original: { transactionType: string; categoryId: string | null },
  ) {
    await this.db.query(
      'UPDATE wallet.card_payments SET original_debit=$3::jsonb WHERE user_id=$1 AND id=$2',
      [this.db.userId, id, JSON.stringify(original)],
    );
  }
  async savePayment(r: CardPayment) {
    const ciphertext = await this.storeAmount('card_payments', r.id, r.amount);
    return this.insert('card_payments', {
      original_debit: r.originalDebit ? JSON.stringify(r.originalDebit) : null,
      id: r.id,
      card_id: r.cardId,
      bill_month: r.billMonth,
      debit_id: r.debitId,
      credit_id: r.creditId,
      amount_minor: ciphertext ? null : r.amount,
      amounts_ciphertext: ciphertext,
      payment_date: r.paymentDate,
      mode: r.mode,
      voided: r.voided,
      version: r.version,
    });
  }
  async update(r: CreditCard) {
    const ciphertext = await this.storeAmount('credit_cards', r.id, r.limit);
    await this.db.query(
      'UPDATE wallet.credit_cards SET name=$3,payment_account_id=$4,closing_day=$5,due_day=$6,limit_minor=$7,archived=$8,artwork=$9,amounts_ciphertext=$10,version=version+1 WHERE user_id=$1 AND id=$2',
      [
        this.db.userId,
        r.id,
        r.name,
        r.paymentAccountId,
        r.closingDay,
        r.dueDay,
        ciphertext ? null : r.limit,
        r.archived,
        r.artwork ?? null,
        ciphertext,
      ],
    );
  }
  async removeCard(id: string, accountId: string) {
    const plans = await this.db.query<{
      id: string;
      card_plans: (PlannedCardBill & { cardId?: string })[] | null;
      card_plans_ciphertext: object | null;
    }>(
      `SELECT id,card_plans,card_plans_ciphertext FROM wallet.monthly_plans
       WHERE user_id=$1 AND (
         card_plans_ciphertext IS NOT NULL
         OR card_plans @> jsonb_build_array(jsonb_build_object('cardId',$2::text))
         OR card_plans @> jsonb_build_array(jsonb_build_object('accountId',$3::text))
       ) ORDER BY id FOR UPDATE`,
      [this.db.userId, id, accountId],
    );
    for (const plan of plans) {
      const existing = await this.db.restoreProtectedPayload(
        'monthly-plan-cards',
        plan.id,
        plan.card_plans ?? [],
        plan.card_plans_ciphertext,
      );
      const remaining = existing.filter(
        (bill) => bill.cardId !== id && bill.accountId !== accountId,
      );
      if (remaining.length === existing.length) continue;
      const stored = await this.db.prepareProtectedPayload(
        'monthly-plan-cards',
        plan.id,
        remaining,
        plan.card_plans_ciphertext !== null,
      );
      await this.db.query(
        `UPDATE wallet.monthly_plans SET card_plans=$2,card_plans_ciphertext=$3,
         version=version+1,updated_at=now() WHERE id=$1`,
        [plan.id, stored.ciphertext ? null : JSON.stringify(stored.plain), stored.ciphertext],
      );
    }
    await this.db.query('DELETE FROM wallet.credit_cards WHERE user_id=$1 AND id=$2', [
      this.db.userId,
      id,
    ]);
    await this.db.query(
      "UPDATE wallet.financial_accounts SET archived_at=now(),version=version+1 WHERE user_id=$1 AND id=$2 AND type='credit_card'",
      [this.db.userId, accountId],
    );
  }
  async bump(id: string) {
    await this.db.query(
      'UPDATE wallet.credit_cards SET version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id],
    );
  }
  async cancelPurchase(id: string) {
    await this.db.query(
      'UPDATE wallet.card_purchases SET canceled=true,version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id],
    );
  }
  async category(id: string, categoryId: string | null) {
    await this.db.query(
      'UPDATE wallet.card_purchases SET category_id=$3,version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id, categoryId],
    );
  }
  async voidPayment(id: string) {
    await this.db.query(
      'UPDATE wallet.card_payments SET voided=true,version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id],
    );
  }
}
