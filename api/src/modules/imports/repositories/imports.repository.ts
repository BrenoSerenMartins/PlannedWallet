import {
  readTransactionAmount,
  transactionAmountEntity,
} from '../../../core/database/transaction-amount.js';
import {
  readTransactionDescription,
  transactionDescriptionEntity,
} from '../../../core/database/transaction-description.js';
import { readImportItem, storeImportItem } from '../../../core/database/import-item-payload.js';
import { readImportBalances } from '../../../core/database/import-balances.js';
import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../../core/database/index.js';
import { isoDate } from '../../../core/rest/index.js';
import type {
  ParsedStatement,
  ImportEntry,
  SavedImportItem,
  ReprocessedImportEntry,
} from '../contracts/statement.js';
import type { TransactionActionType } from '../../../core/database/transaction-action.js';
@Injectable()
export class ImportsRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  runTransactionAction<T>(type: TransactionActionType, action: () => Promise<T>) {
    return this.db.runTransactionAction(type, action);
  }

  async categoryHistory(accountId: string, source: string) {
    const rows = await this.db.query(
      `SELECT t.id,t.description,t.description_ciphertext,t.transaction_type,t.category_id
      FROM wallet.transactions t WHERE t.user_id=$1 AND t.account_id=$2 AND t.source_kind=$3
      AND t.reversed_at IS NULL AND t.category_choice_explicit AND t.refund_of_id IS NULL
      AND t.transfer_group_id IS NULL AND t.managed_kind IS NULL AND t.balance_adjustment IS NULL
      ORDER BY t.transaction_date DESC,t.id LIMIT 500`,
      [this.db.userId, accountId, source],
    );
    return Promise.all(
      rows.map(async (row) => ({
        description: await readTransactionDescription(
          this.db,
          row.id,
          row.description,
          row.description_ciphertext,
        ),
        type: String(row.transaction_type),
        categoryId: row.category_id as string | null,
      })),
    );
  }
  async monthMovements(accountId: string, month: string, lock: boolean) {
    const rows = await this.db.query(
      `SELECT t.*,
      (t.transfer_group_id IS NOT NULL OR t.managed_kind IS NOT NULL OR t.refund_of_id IS NOT NULL OR t.balance_adjustment IS NOT NULL
       OR EXISTS(SELECT FROM wallet.transaction_claims c WHERE c.transaction_id=t.id)
       OR EXISTS(SELECT FROM wallet.transactions r WHERE r.refund_of_id=t.id AND r.reversed_at IS NULL)) AS protected
       FROM wallet.transactions t WHERE t.user_id=$1 AND t.account_id=$2 AND t.reversed_at IS NULL
       AND t.transaction_date >= $3::date AND t.transaction_date < $3::date + interval '1 month'
       ORDER BY t.transaction_date,t.id ${lock ? 'FOR UPDATE OF t' : ''}`,
      [this.db.userId, accountId, month + '-01'],
    );
    return Promise.all(
      rows.map(async (r) => ({
        id: String(r.id),
        date: isoDate(r.transaction_date),
        version: Number(r.version),
        reference: r.source_operation_id,
        amount: Number(
          await readTransactionAmount(this.db, {
            id: r.id,
            amount_minor: r.amount_minor,
            amount_ciphertext: r.amount_ciphertext,
          }),
        ),
        description: await readTransactionDescription(
          this.db,
          r.id,
          r.description,
          r.description_ciphertext,
        ),
        explicit: !!r.category_choice_explicit,
        refundOfId: r.refund_of_id,
        protected: !!r.protected,
        type: r.transaction_type,
        batchId: r.import_batch_id,
        sourceRow: r.source_row,
      })),
    );
  }
  async closedBatch(accountId: string, month: string) {
    const [row] = await this.db.query(
      'SELECT id FROM wallet.import_batches WHERE user_id=$1 AND account_id=$2 AND closed_month=$3',
      [this.db.userId, accountId, month + '-01'],
    );
    return row?.id as string | undefined;
  }
  async releaseMonth(id: string) {
    await this.db.query(
      'UPDATE wallet.import_batches SET closed_month=NULL,version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id],
    );
    await this.db.query(
      'UPDATE wallet.transactions SET statement_lock_id=NULL WHERE user_id=$1 AND statement_lock_id=$2',
      [this.db.userId, id],
    );
  }
  async correctStatementMovement(id: string, item: SavedImportItem) {
    const amount = await this.db.prepareProtectedPayload(
      transactionAmountEntity,
      id,
      String(item.amount),
    );
    const description = await this.db.prepareProtectedPayload(
      transactionDescriptionEntity,
      id,
      item.description,
    );
    await this.db.query(
      `UPDATE wallet.transactions SET transaction_date=$3,amount_minor=$4,amount_ciphertext=$5,
    description=$6,description_ciphertext=$7,version=version+1,updated_at=now()
    WHERE user_id=$1 AND id=$2 AND reversed_at IS NULL`,
      [
        this.db.userId,
        id,
        item.transactionDate,
        amount.plain,
        amount.ciphertext,
        description.plain,
        description.ciphertext,
      ],
    );
  }
  async closeMonth(id: string, month: string, locks: string[], neutral: string[], annul: string[]) {
    await this.db.query(
      `UPDATE wallet.transactions SET reversed_at=now(),annulled_by_statement_id=$2,version=version+1
      WHERE user_id=$1 AND id=ANY($3::uuid[]) AND reversed_at IS NULL`,
      [this.db.userId, id, annul],
    );
    await this.db.query(
      `UPDATE wallet.transactions SET transaction_type='transfer',category_id=NULL,classification_rule_id=NULL,category_origin=NULL,version=version+1
      WHERE user_id=$1 AND id=ANY($2::uuid[])`,
      [this.db.userId, neutral],
    );
    await this.db.query(
      'UPDATE wallet.transactions SET statement_lock_id=$2 WHERE user_id=$1 AND id=ANY($3::uuid[])',
      [this.db.userId, id, locks],
    );
    await this.db.query(
      'UPDATE wallet.import_batches SET closed_month=$3,version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id, month + '-01'],
    );
  }
  async annulled(id: string) {
    const rows = await this.db.query(
      'SELECT * FROM wallet.transactions WHERE user_id=$1 AND annulled_by_statement_id=$2 ORDER BY transaction_date,id',
      [this.db.userId, id],
    );
    return Promise.all(
      rows.map(async (r) => ({
        date: isoDate(r.transaction_date),
        description: await readTransactionDescription(
          this.db,
          r.id,
          r.description,
          r.description_ciphertext,
        ),
        amount: Number(
          await readTransactionAmount(this.db, {
            id: r.id,
            amount_minor: r.amount_minor,
            amount_ciphertext: r.amount_ciphertext,
          }),
        ),
      })),
    );
  }
  async list() {
    return this.db.query(
      'SELECT id,file_name AS "fileName",status,created_at AS "createdAt" FROM wallet.import_batches WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100',
      [this.db.userId],
    );
  }
  async get(id: string, lock = false) {
    const [batch] = await this.db.query(
      `SELECT * FROM wallet.import_batches WHERE user_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`,
      [this.db.userId, id],
    );
    return batch
      ? Object.assign(batch, {
          ...batch,
          ...(await readImportBalances(this.db, id, {
            opening_balance_minor: batch.opening_balance_minor,
            closing_balance_minor: batch.closing_balance_minor,
            amounts_ciphertext: batch.amounts_ciphertext,
          })),
        })
      : undefined;
  }
  async items(id: string): Promise<SavedImportItem[]> {
    const rows = await this.db.query(
      'SELECT * FROM wallet.import_items WHERE user_id=$1 AND batch_id=$2 ORDER BY source_row',
      [this.db.userId, id],
    );
    return Promise.all(
      rows.map(async (r) => {
        const payload = await readImportItem(this.db, r as Parameters<typeof readImportItem>[1]);
        return {
          ...r.classification_intent,
          id: r.id,
          sourceRow: r.source_row,
          transactionDate: isoDate(r.transaction_date),
          description: payload.description,
          amount: Number(payload.amount_minor),
          balanceAfter:
            payload.balance_after_minor === null ? null : Number(payload.balance_after_minor),
          metadata: Object.keys(payload.report_metadata ?? {}).length
            ? payload.report_metadata
            : null,
          sourceOperationId: r.source_operation_id,
          transactionType: r.transaction_type,
          selected: r.selected,
          duplicateCandidate: r.duplicate_candidate,
          categoryId: r.category_id,
          linkedTransactionId: r.linked_transaction_id,
          confirmNew: r.confirm_new,
          refundOfId: r.refund_of_id,
        };
      }),
    );
  }
  async previousImports(accountId: string, date: string, excludeBatchId: string) {
    const rows = await this.db.query(
      `SELECT b.id,b.file_name,b.status,min(i.transaction_date) AS first_date,max(i.transaction_date) AS last_date
       FROM wallet.import_batches b JOIN wallet.import_items i ON i.batch_id=b.id
       WHERE b.user_id=$1 AND b.account_id=$2 AND b.id<>$3 AND b.report_type='account_statement'
       AND (b.status='history' OR (b.status='draft' AND b.expires_at>now()))
       GROUP BY b.id,b.file_name,b.status HAVING min(i.transaction_date)<$4
       ORDER BY max(i.transaction_date) DESC,b.id LIMIT 5`,
      [this.db.userId, accountId, excludeBatchId, date],
    );
    return rows.map((row) => ({
      id: row.id,
      fileName: row.file_name,
      status: row.status,
      firstDate: isoDate(row.first_date),
      lastDate: isoDate(row.last_date),
    }));
  }
  async sameFile(accountId: string, hash: string) {
    await this.db.query(
      "DELETE FROM wallet.import_batches WHERE user_id=$1 AND account_id=$2 AND file_hash=$3 AND status='draft' AND history_saved_at IS NULL AND expires_at<now()",
      [this.db.userId, accountId, hash],
    );

    const [r] = await this.db.query(
      "SELECT id FROM wallet.import_batches WHERE user_id=$1 AND account_id=$2 AND file_hash=$3 AND status IN ('draft','confirmed','history')",
      [this.db.userId, accountId, hash],
    );
    return r;
  }
  async duplicateSources(accountId: string, from: string, to: string, excludeBatchId: string) {
    const rows = await this.db.query(
      `SELECT t.id,t.description_ciphertext,coalesce(i.transaction_date,t.transaction_date) AS transaction_date,t.amount_minor,t.amount_ciphertext,t.description,coalesce(i.source_operation_id,t.source_operation_id) AS source_operation_id,i.balance_after_minor,CASE WHEN i.id IS NOT NULL THEN to_jsonb(i) END AS original_item
       FROM wallet.transactions t LEFT JOIN wallet.import_items i ON i.batch_id=t.import_batch_id AND i.source_row=t.source_row
       WHERE t.user_id=$1 AND t.account_id=$2 AND coalesce(i.transaction_date,t.transaction_date) BETWEEN $3 AND $4 AND t.reversed_at IS NULL AND t.import_batch_id IS DISTINCT FROM $5`,
      [this.db.userId, accountId, from, to, excludeBatchId],
    );
    return Promise.all(
      rows.map(async (r) => {
        const payload = r.original_item
          ? await readImportItem(this.db, r.original_item)
          : {
              amount_minor: (
                await readTransactionAmount(this.db, {
                  id: r.id,
                  amount_minor: r.amount_minor,
                  amount_ciphertext: r.amount_ciphertext,
                })
              ).toString(),
              balance_after_minor: r.balance_after_minor,
              description: await readTransactionDescription(
                this.db,
                r.id,
                r.description,
                r.description_ciphertext,
              ),
            };
        return {
          transactionDate: isoDate(r.transaction_date),
          amount: Number(payload.amount_minor),
          description: payload.description,
          sourceOperationId: r.source_operation_id,
          balanceAfter:
            payload.balance_after_minor == null ? null : Number(payload.balance_after_minor),
        };
      }),
    );
  }
  private async storeBalances(id: string, statement: ParsedStatement) {
    const { openingBalance, closingBalance } = statement;
    if (openingBalance == null || closingBalance == null)
      return { openingBalance, closingBalance, ciphertext: null };
    const { ciphertext } = await this.db.prepareProtectedPayload('import_batches', id, [
      openingBalance,
      closingBalance,
    ]);
    return {
      openingBalance: ciphertext ? null : openingBalance,
      closingBalance: ciphertext ? null : closingBalance,
      ciphertext,
    };
  }

  async create(
    accountId: string,
    hash: string,
    fileName: string,
    version: string,
    statement: ParsedStatement,
  ) {
    const id = randomUUID();
    const balances = await this.storeBalances(id, statement);
    await this.db.query(
      'INSERT INTO wallet.import_batches(id,user_id,account_id,file_hash,file_name,mapper_version,opening_balance_minor,closing_balance_minor,report_type,amounts_ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [
        id,
        this.db.userId,
        accountId,
        hash,
        fileName.slice(0, 160),
        version,
        balances.openingBalance,
        balances.closingBalance,
        statement.reportType ?? 'account_statement',
        balances.ciphertext,
      ],
    );
    return id;
  }
  private storeItem(id: string, item: ImportEntry) {
    return storeImportItem(this.db, id, {
      amount_minor: item.amount,
      description: item.description,
      balance_after_minor: item.balanceAfter,
      report_metadata: item.metadata ?? {},
    });
  }

  async addItem(batchId: string, item: ImportEntry, duplicate: boolean) {
    const id = randomUUID();
    const stored = await this.storeItem(id, item);
    await this.db.query(
      'INSERT INTO wallet.import_items(id,user_id,batch_id,source_row,transaction_date,description,amount_minor,balance_after_minor,source_operation_id,transaction_type,duplicate_candidate,selected,report_metadata,financial_ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [
        id,
        this.db.userId,
        batchId,
        item.sourceRow,
        item.transactionDate,
        stored.description,
        stored.amount_minor,
        stored.balance_after_minor,
        item.sourceOperationId,
        item.transactionType,
        duplicate,
        !duplicate,
        stored.report_metadata,
        stored.financial_ciphertext,
      ],
    );
  }
  async replaceUnconfirmedSource(
    id: string,
    statement: ParsedStatement,
    items: ReprocessedImportEntry[],
    mapperVersion: string,
  ) {
    const rows = await Promise.all(
      items.map(async (item) => ({
        id: item.id,
        source_row: item.sourceRow,
        transaction_date: item.transactionDate,
        ...(await this.storeItem(item.id, item)),
        source_operation_id: item.sourceOperationId,
        transaction_type: item.transactionType,
        selected: item.selected,
        category_id: item.categoryId,
        duplicate_candidate: item.duplicateCandidate,
        linked_transaction_id: item.linkedTransactionId ?? null,
        confirm_new: item.confirmNew ?? false,
        refund_of_id: item.refundOfId ?? null,
        classification_intent: {
          categoryChoiceExplicit: item.categoryChoiceExplicit,
          pocketId: item.pocketId,
          pocketReferenceDecision: item.pocketReferenceDecision,
          cardId: item.cardId,
          cardBillMonth: item.cardBillMonth,
          counterpartyId: item.counterpartyId,
          counterpartyName: item.counterpartyName,
          rememberCategory: item.rememberCategory,
          rememberCounterparty: item.rememberCounterparty,
        },
      })),
    );
    await this.db.query('DELETE FROM wallet.import_items WHERE user_id=$1 AND batch_id=$2', [
      this.db.userId,
      id,
    ]);
    await this.db.query(
      `INSERT INTO wallet.import_items(id,user_id,batch_id,source_row,transaction_date,description,amount_minor,balance_after_minor,source_operation_id,transaction_type,selected,category_id,duplicate_candidate,report_metadata,linked_transaction_id,confirm_new,refund_of_id,classification_intent,financial_ciphertext)
      SELECT r.id,$1,$2,r.source_row,r.transaction_date,r.description,r.amount_minor,r.balance_after_minor,r.source_operation_id,r.transaction_type,r.selected,r.category_id,r.duplicate_candidate,r.report_metadata,r.linked_transaction_id,r.confirm_new,r.refund_of_id,r.classification_intent,r.financial_ciphertext
      FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,source_row integer,transaction_date date,description text,amount_minor bigint,balance_after_minor bigint,source_operation_id text,transaction_type text,selected boolean,category_id uuid,duplicate_candidate boolean,report_metadata jsonb,linked_transaction_id uuid,confirm_new boolean,refund_of_id uuid,classification_intent jsonb,financial_ciphertext jsonb)`,
      [this.db.userId, id, JSON.stringify(rows)],
    );
    const balances = await this.storeBalances(id, statement);
    await this.db.query(
      `UPDATE wallet.import_batches SET mapper_version=$3,opening_balance_minor=$4,closing_balance_minor=$5,amounts_ciphertext=$6,version=version+1,
      expires_at=CASE WHEN status='draft' THEN now()+interval '24 hours' ELSE expires_at END WHERE user_id=$1 AND id=$2 AND status IN ('draft','history')`,
      [
        this.db.userId,
        id,
        mapperVersion,
        balances.openingBalance,
        balances.closingBalance,
        balances.ciphertext,
      ],
    );
  }
  async applyAutomaticTypes(batchId: string, items: { id: string; transactionType: string }[]) {
    if (!items.length) return;
    await this.db.query(
      `UPDATE wallet.import_items i SET transaction_type=source.type
       FROM unnest($3::uuid[],$4::text[]) source(id,type)
       WHERE i.user_id=$1 AND i.batch_id=$2 AND i.id=source.id AND i.transaction_type='unclassified'`,
      [
        this.db.userId,
        batchId,
        items.map((item) => item.id),
        items.map((item) => item.transactionType),
      ],
    );
  }
  async advanceVersion(id: string) {
    await this.db.query(
      'UPDATE wallet.import_batches SET version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id],
    );
  }
  async updateItem(
    batchId: string,
    id: string,
    input: {
      counterpartyId?: string | null;
      counterpartyName?: string | null;
      rememberCategory?: boolean;
      rememberCounterparty?: boolean;
      selected: boolean;
      transactionType: string;
      categoryChoiceExplicit?: boolean;
      categoryId?: string | null;
      pocketId?: string | null;
      pocketReferenceDecision?: SavedImportItem['pocketReferenceDecision'];
      cardId?: string | null;
      cardBillMonth?: string | null;
      linkedTransactionId?: string | null;
      confirmNew?: boolean;
      refundOfId?: string | null;
    },
  ) {
    await this.db.query(
      'UPDATE wallet.import_items SET selected=$4,transaction_type=$5,category_id=$6,linked_transaction_id=$7,confirm_new=$8,refund_of_id=$9,classification_intent=classification_intent || $10::jsonb WHERE user_id=$1 AND batch_id=$2 AND id=$3',
      [
        this.db.userId,
        batchId,
        id,
        input.selected,
        input.transactionType,
        input.categoryId ?? null,
        input.linkedTransactionId ?? null,
        input.confirmNew ?? false,
        input.refundOfId ?? null,
        JSON.stringify({
          categoryChoiceExplicit: input.categoryChoiceExplicit,
          pocketId: input.pocketId,
          pocketReferenceDecision: input.pocketReferenceDecision,
          cardId: input.cardId ?? null,
          cardBillMonth: input.cardBillMonth ?? null,
          counterpartyId: input.counterpartyId,
          counterpartyName: input.counterpartyName,
          rememberCategory: input.rememberCategory,
          rememberCounterparty: input.rememberCounterparty,
        }),
      ],
    );
    if (input.refundOfId)
      await this.db.query(
        `UPDATE wallet.import_items i SET transaction_type=t.transaction_type,category_id=t.category_id FROM wallet.transactions t WHERE i.user_id=$1 AND i.batch_id=$2 AND i.id=$3 AND t.id=i.refund_of_id AND t.reversed_at IS NULL`,
        [this.db.userId, batchId, id],
      );
    await this.db.query(
      'UPDATE wallet.import_batches SET version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, batchId],
    );
  }
  async retainHistory(id: string) {
    await this.db.query(
      "UPDATE wallet.import_batches SET status='history',history_saved_at=coalesce(history_saved_at,now()),version=version+1 WHERE user_id=$1 AND id=$2",
      [this.db.userId, id],
    );
  }
  async reopenHistory(id: string) {
    await this.db.query(
      "UPDATE wallet.import_batches SET status='draft',expires_at=now()+interval '24 hours',version=version+1 WHERE user_id=$1 AND id=$2",
      [this.db.userId, id],
    );
  }
  async mark(id: string, status: 'confirmed' | 'reversed') {
    await this.db.query(
      `UPDATE wallet.import_batches SET status=$3,${status === 'confirmed' ? 'confirmed_at' : 'reversed_at'}=now(),version=version+1 WHERE user_id=$1 AND id=$2`,
      [this.db.userId, id, status],
    );
  }
}
