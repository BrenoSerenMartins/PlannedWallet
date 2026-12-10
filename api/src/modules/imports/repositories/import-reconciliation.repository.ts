import {
  readTransactionAmount,
  sumTransactionAmounts,
} from '../../../core/database/transaction-amount.js';
import { readTransactionDescription } from '../../../core/database/transaction-description.js';
import {
  readSourceEvidence,
  type StoredSourceEvidence,
} from '../../../core/database/source-evidence-storage.js';
import { readImportItem } from '../../../core/database/import-item-payload.js';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';
import { isoDate } from '../../../core/rest/index.js';
import type { SourceEvidence } from '../../../core/integration/index.js';
export interface ReconciliationCandidate {
  id: string;
  reference: string | null;
  date: string;
  amount: number;
  description: string;
  modified: boolean;
  evidence: { key: string; data: SourceEvidence }[];
  source: SourceEvidence | null;
}
@Injectable()
export class ImportReconciliationRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}
  async refundOrigins(accountId: string, to: string) {
    const rows = await this.db.query(
      `SELECT t.id,t.description,t.description_ciphertext,t.category_id,t.transaction_type,t.amount_minor,t.amount_ciphertext,t.transaction_date,t.source_operation_id,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'amount_minor',r.amount_minor::text,'amount_ciphertext',r.amount_ciphertext))
         FROM wallet.transactions r WHERE r.refund_of_id=t.id AND r.reversed_at IS NULL),'[]'::jsonb) AS refunds
      FROM wallet.transactions t WHERE t.user_id=$1 AND t.account_id=$2 AND t.reversed_at IS NULL AND t.refund_of_id IS NULL AND t.balance_adjustment IS NULL AND t.transaction_type IN ('income','expense') AND t.transaction_date<=$3 ORDER BY t.transaction_date DESC,t.id LIMIT 20001`,
      [this.db.userId, accountId, to],
    );
    return Promise.all(
      rows.map(async (row) => {
        const amount = await readTransactionAmount(this.db, {
          id: row.id,
          amount_minor: row.amount_minor,
          amount_ciphertext: row.amount_ciphertext,
        });
        const refunded = await sumTransactionAmounts(this.db, row.refunds, true);
        return {
          id: row.id,
          description: await readTransactionDescription(
            this.db,
            row.id,
            row.description,
            row.description_ciphertext,
          ),
          categoryId: row.category_id as string | null,
          transactionType: row.transaction_type as 'income' | 'expense',
          amount: Number(amount),
          remaining: Number((amount < 0n ? -amount : amount) - refunded),
          date: isoDate(row.transaction_date),
          reference: row.source_operation_id as string | null,
        };
      }),
    );
  }
  async candidates(accountId: string, references: string[], from: string, to: string) {
    const rows = await this.db.query(
      `SELECT t.id,t.description,t.description_ciphertext,t.amount_minor AS current_amount,t.amount_ciphertext,t.transaction_date AS current_date,coalesce(i.source_operation_id,t.source_operation_id) AS reference,
       coalesce(i.transaction_date,t.transaction_date) AS original_date,
       b.report_type,CASE WHEN i.id IS NOT NULL THEN to_jsonb(i) END AS original_item,
       coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.source_key) FROM wallet.transaction_sources s WHERE s.transaction_id=t.id),'[]'::jsonb) AS evidence
       FROM wallet.transactions t LEFT JOIN wallet.import_items i ON i.batch_id=t.import_batch_id AND i.source_row=t.source_row
       LEFT JOIN wallet.import_batches b ON b.id=t.import_batch_id
       WHERE t.user_id=$1 AND t.account_id=$2 AND t.reversed_at IS NULL AND t.balance_adjustment IS NULL
       AND (coalesce(i.source_operation_id,t.source_operation_id)=ANY($3::text[])
        OR coalesce(i.transaction_date,t.transaction_date) BETWEEN $4 AND $5
        OR EXISTS(SELECT 1 FROM wallet.transaction_sources s WHERE s.transaction_id=t.id AND s.source_data->>'reference'=ANY($3::text[])))
       ORDER BY t.id LIMIT 20001`,
      [this.db.userId, accountId, references, from, to],
    );
    return Promise.all(
      rows.map(async (row) => {
        const description = await readTransactionDescription(
          this.db,
          row.id,
          row.description,
          row.description_ciphertext,
        );
        const original = row.original_item
          ? await readImportItem(this.db, row.original_item)
          : null;
        const metadata = original?.report_metadata as
          (SourceEvidence & { settlementTimestamp?: string }) | undefined;
        const currentAmount = Number(
          await readTransactionAmount(this.db, {
            id: row.id,
            amount_minor: row.current_amount,
            amount_ciphertext: row.amount_ciphertext,
          }),
        );
        const amount = Number(original?.amount_minor ?? currentAmount);
        const source: SourceEvidence | null =
          row.reference && row.report_type
            ? {
                reportType: row.report_type,
                description: original?.description ?? description,
                ...(row.report_type === 'settlement' && metadata?.storeId
                  ? { storeId: metadata.storeId }
                  : {}),
                reference: row.reference,
                date: isoDate(row.original_date),
                amount: amount,
                balance:
                  original?.balance_after_minor == null
                    ? null
                    : Number(original.balance_after_minor),
                eventType: metadata?.eventType ?? null,
                timestamp:
                  row.report_type === 'settlement' ? (metadata?.settlementTimestamp ?? null) : null,
                installmentNumber: metadata?.installmentNumber ?? null,
              }
            : null;
        return {
          id: row.id,
          modified:
            currentAmount !== amount || isoDate(row.current_date) !== isoDate(row.original_date),
          reference: row.reference,
          date: isoDate(row.original_date),
          amount: amount,
          description,
          source,
          evidence: await Promise.all(
            (row.evidence as StoredSourceEvidence[]).map(async (evidence) => ({
              key: evidence.source_key,
              data: await readSourceEvidence(this.db, evidence),
            })),
          ),
        };
      }),
    );
  }
  async link(batchId: string, itemId: string, transactionId: string, sourceKey: string | null) {
    await this.db.query(
      `UPDATE wallet.import_items i SET linked_transaction_id=t.id,source_key=$5 FROM wallet.transactions t, wallet.import_batches b
      WHERE i.user_id=$1 AND i.batch_id=$2 AND i.id=$3 AND b.id=i.batch_id AND t.id=$4 AND t.account_id=b.account_id AND t.reversed_at IS NULL`,
      [this.db.userId, batchId, itemId, transactionId, sourceKey],
    );
  }
}
