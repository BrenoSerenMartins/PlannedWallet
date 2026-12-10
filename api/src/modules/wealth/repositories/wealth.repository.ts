import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';
import { isoDate } from '../../../core/rest/index.js';
import type {
  InvestmentHolding,
  InvestmentEvent,
  WealthItem,
  WealthHistory,
  WealthSnapshot,
} from '../../../core/integration/index.js';
import {
  financialAmountColumns,
  type FinancialAmountTable,
} from '../../../core/crypto/financial-amount-storage.js';

@Injectable()
export class WealthRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private readAmounts(table: FinancialAmountTable, row: Record<string, any>) {
    return this.db.restoreProtectedPayload(
      table,
      row.id,
      financialAmountColumns[table].map((column) => Number(row[column])),
      row.amounts_ciphertext,
    );
  }

  private async storeAmounts(
    table: FinancialAmountTable,
    id: string,
    amounts: number[],
    preserve = false,
  ) {
    return (await this.db.prepareProtectedPayload(table, id, amounts, preserve)).ciphertext;
  }

  private async keepEncrypted(table: FinancialAmountTable, id: string, amounts: number[]) {
    const [row] = await this.db.query(
      `SELECT amounts_ciphertext IS NOT NULL AS encrypted FROM wallet.${table}
       WHERE user_id=$1 AND id=$2 FOR UPDATE`,
      [this.db.userId, id],
    );
    return this.storeAmounts(table, id, amounts, row?.encrypted === true);
  }

  async lock() {
    await this.db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1||':wealth:'||wallet.current_workspace_id()::text,0))",
      [this.db.userId],
    );
  }
  async snapshot(): Promise<WealthSnapshot> {
    const get = (table: string) =>
      this.db.query(`SELECT * FROM wallet.${table} WHERE user_id=$1 ORDER BY id`, [this.db.userId]);
    const [holdings, events, items, history] = await Promise.all(
      ['investment_holdings', 'investment_events', 'wealth_items', 'wealth_history'].map(get),
    );
    return {
      holdings: await Promise.all(
        holdings.map(async (r) => {
          const [capital, marketValue] = await this.readAmounts('investment_holdings', r);
          return {
            id: r.id,
            accountId: r.account_id,
            name: r.name,
            provider: r.provider,
            productType: r.product_type,
            capital,
            marketValue,
            valuationDate: isoDate(r.valuation_date),
            valuationMethod: r.valuation_method,
            openedDate: isoDate(r.opened_date),
            lastEventId: r.last_event_id,
            archived: r.archived,
            version: r.version,
          };
        }),
      ),
      events: await Promise.all(
        events.map(async (r) => {
          const [amount, capitalRemoved] = await this.readAmounts('investment_events', r);
          return {
            id: r.id,
            holdingId: r.holding_id,
            kind: r.kind,
            eventDate: isoDate(r.event_date),
            amount,
            capitalRemoved,
            beforeState: await this.db.restoreProtectedPayload(
              'investment-before-state',
              r.id,
              r.before_state,
              r.before_state_ciphertext,
            ),
            details: await this.db.restoreProtectedPayload(
              'investment-details',
              r.id,
              r.details,
              r.details_ciphertext,
            ),
            debitId: r.debit_id,
            creditId: r.credit_id,
            resultId: r.result_id,
            linkedId: r.linked_id,
            undone: r.undone,
            undoOfId: r.undo_of_id,
            createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
          };
        }),
      ),
      items: await Promise.all(
        items.map(async (r) => {
          const [value] = await this.readAmounts('wealth_items', r);
          return {
            id: r.id,
            name: r.name,
            kind: r.kind,
            value,
            valuationDate: isoDate(r.valuation_date),
            notes: r.notes,
            archived: r.archived,
            version: r.version,
          };
        }),
      ),
      history: await Promise.all(
        history.map(async (r) => ({
          id: r.id,
          kind: r.kind,
          data: await this.db.restoreProtectedPayload(
            'wealth-history',
            r.id,
            r.data,
            r.data_ciphertext,
          ),
          createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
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
  async saveHolding(r: InvestmentHolding) {
    const ciphertext = await this.storeAmounts('investment_holdings', r.id, [
      r.capital,
      r.marketValue,
    ]);
    return this.insert('investment_holdings', {
      id: r.id,
      account_id: r.accountId,
      name: r.name,
      provider: r.provider,
      product_type: r.productType,
      capital_minor: ciphertext ? null : r.capital,
      market_minor: ciphertext ? null : r.marketValue,
      amounts_ciphertext: ciphertext,
      valuation_date: r.valuationDate,
      valuation_method: r.valuationMethod,
      opened_date: r.openedDate,
      last_event_id: r.lastEventId,
      archived: r.archived,
      version: r.version,
    });
  }
  async updateHolding(r: InvestmentHolding) {
    const ciphertext = await this.keepEncrypted('investment_holdings', r.id, [
      r.capital,
      r.marketValue,
    ]);
    await this.db.query(
      'UPDATE wallet.investment_holdings SET name=$3,provider=$4,product_type=$5,capital_minor=$6,market_minor=$7,valuation_date=$8,valuation_method=$9,last_event_id=$10,archived=$11,amounts_ciphertext=$12,version=version+1 WHERE user_id=$1 AND id=$2',
      [
        this.db.userId,
        r.id,
        r.name,
        r.provider,
        r.productType,
        ciphertext ? null : r.capital,
        ciphertext ? null : r.marketValue,
        r.valuationDate,
        r.valuationMethod,
        r.lastEventId,
        r.archived,
        ciphertext,
      ],
    );
  }
  async saveEvent(r: InvestmentEvent) {
    const ciphertext = await this.storeAmounts('investment_events', r.id, [
      r.amount,
      r.capitalRemoved,
    ]);
    const before = await this.db.prepareProtectedPayload(
      'investment-before-state',
      r.id,
      r.beforeState,
    );
    const details = await this.db.prepareProtectedPayload('investment-details', r.id, r.details);
    return this.insert('investment_events', {
      id: r.id,
      holding_id: r.holdingId,
      kind: r.kind,
      event_date: r.eventDate,
      amount_minor: ciphertext ? null : r.amount,
      capital_removed_minor: ciphertext ? null : r.capitalRemoved,
      amounts_ciphertext: ciphertext,
      before_state: before.ciphertext ? null : JSON.stringify(before.plain),
      before_state_ciphertext: before.ciphertext,
      details: details.ciphertext ? null : JSON.stringify(details.plain),
      details_ciphertext: details.ciphertext,
      debit_id: r.debitId,
      credit_id: r.creditId,
      result_id: r.resultId,
      linked_id: r.linkedId,
      undone: r.undone,
      undo_of_id: r.undoOfId,
      created_at: r.createdAt,
    });
  }
  async markUndone(id: string) {
    await this.db.query(
      'UPDATE wallet.investment_events SET undone=true WHERE user_id=$1 AND id=$2',
      [this.db.userId, id],
    );
  }
  async saveItem(r: WealthItem) {
    const ciphertext = await this.storeAmounts('wealth_items', r.id, [r.value]);
    return this.insert('wealth_items', {
      id: r.id,
      name: r.name,
      kind: r.kind,
      value_minor: ciphertext ? null : r.value,
      amounts_ciphertext: ciphertext,
      valuation_date: r.valuationDate,
      notes: r.notes,
      archived: r.archived,
      version: r.version,
    });
  }
  async updateItem(r: WealthItem) {
    const ciphertext = await this.keepEncrypted('wealth_items', r.id, [r.value]);
    await this.db.query(
      'UPDATE wallet.wealth_items SET name=$3,value_minor=$4,valuation_date=$5,notes=$6,archived=$7,amounts_ciphertext=$8,version=version+1 WHERE user_id=$1 AND id=$2',
      [
        this.db.userId,
        r.id,
        r.name,
        ciphertext ? null : r.value,
        r.valuationDate,
        r.notes,
        r.archived,
        ciphertext,
      ],
    );
  }
  async saveHistory(r: WealthHistory) {
    const stored = await this.db.prepareProtectedPayload('wealth-history', r.id, r.data);
    return this.insert('wealth_history', {
      id: r.id,
      kind: r.kind,
      data: stored.ciphertext ? null : JSON.stringify(stored.plain),
      data_ciphertext: stored.ciphertext,
      created_at: r.createdAt,
    });
  }
}
