import type { RulePreview } from '../../../core/integration/index.js';
import {
  readTransactionAmount,
  sumTransactionAmounts,
  transactionAmountEntity,
  type StoredTransactionAmount,
} from '../../../core/database/transaction-amount.js';
import {
  readTransactionDescription,
  transactionDescriptionEntity,
} from '../../../core/database/transaction-description.js';
import {
  readSourceEvidence,
  sourceEvidenceMetadata,
  sourceEvidenceRecordId,
  type StoredSourceEvidence,
} from '../../../core/database/source-evidence-storage.js';
import {
  readAccountDailyTotals,
  readDailyTotals,
} from '../../../core/database/account-daily-totals.js';
import { recognizedCounterpartiesSql } from './counterparty-recognition-sql.js';
import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  FinancialCryptoService,
  type FinancialEnvelope,
} from '../../../core/crypto/financial-crypto.js';
import { DatabaseService } from '../../../core/database/index.js';
import type { PlanningActual, TransactionInput } from '../../../core/integration/index.js';
import {
  comparableCounterpartyIdentifier,
  sourceEvidenceKey,
  type SourceEvidence,
} from '../../../core/integration/index.js';
import { isoDate, exactAmount } from '../../../core/rest/index.js';
import { transactionResource } from '../mappers/transaction.mapper.js';
// Mirror ILIKE without regular-expression backtracking on user-supplied wildcards.
function descriptionSearch(search: string) {
  const tokens = `%${search.toLowerCase()}%`.match(/\\[\s\S]|[\s\S]/gu) ?? [];
  return (description: string) => {
    const characters = Array.from(description.toLowerCase());
    let pattern = 0;
    let index = 0;
    let wildcard = -1;
    let consumed = 0;
    while (index < characters.length) {
      const token = tokens[pattern];
      if (token === '%') {
        wildcard = pattern++;
        consumed = index;
      } else if (token === '_' || token?.replace(/^\\/u, '') === characters[index]) {
        pattern++;
        index++;
      } else if (wildcard >= 0) {
        pattern = wildcard + 1;
        index = ++consumed;
      } else {
        return false;
      }
    }
    while (tokens[pattern] === '%') pattern++;
    return pattern === tokens.length;
  };
}
function evidenceSql(alias = 'wallet.transactions') {
  return `coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.source_key)
    FROM wallet.transaction_sources s WHERE s.transaction_id=${alias}.id),'[]'::jsonb)`;
}
function cardPaymentSql(alias = 'wallet.transactions') {
  return `(SELECT json_build_object('cardId',p.card_id,'billMonth',p.bill_month,'cardName',c.name,'paymentId',p.id)
    FROM wallet.card_payments p JOIN wallet.credit_cards c ON c.id=p.card_id AND c.user_id=p.user_id AND c.workspace_id=p.workspace_id
    WHERE p.user_id=${alias}.user_id AND p.workspace_id=${alias}.workspace_id AND NOT p.voided
      AND ${alias}.id IN (p.debit_id,p.credit_id) LIMIT 1)`;
}
function benefitDeferralSql(alias = 'wallet.transactions') {
  return `(${alias}.transaction_type='income' AND EXISTS(
    SELECT 1 FROM wallet.financial_accounts a
    WHERE a.id=${alias}.account_id AND a.user_id=${alias}.user_id
      AND a.workspace_id=${alias}.workspace_id
      AND a.type IN ('benefit_food','benefit_meal') AND a.benefit_credit_month='following'))`;
}
function reportingDate(row: Record<string, any>) {
  const day = isoDate(row.transaction_date);
  if (!row.benefit_deferral || BigInt(row.amount_minor) <= 0n) return day;
  const next = new Date(day.slice(0, 7) + '-01T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.toISOString().slice(0, 10);
}
export interface LedgerFilter {
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
  reconciliation?: string;
  type?: string;
  search?: string;
  cursor?: string;
  limit: number;
}
type LedgerLabels = { merchant: string | null; counterparty: string | null };

import type { TransactionActionType } from '../../../core/database/transaction-action.js';
@Injectable()
export class LedgerRepository {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Optional() @Inject(FinancialCryptoService) private readonly crypto?: FinancialCryptoService,
  ) {}

  runTransactionAction<T>(type: TransactionActionType, action: () => Promise<T>) {
    return this.db.runTransactionAction(type, action);
  }

  private async readLabels(
    row: LedgerLabels & { id: string; labels_ciphertext: FinancialEnvelope | null },
  ) {
    if (!row.labels_ciphertext) return { merchant: row.merchant, counterparty: row.counterparty };
    if (!this.crypto) throw new Error('Financial crypto is required to read transaction labels.');
    return this.crypto.decrypt<LedgerLabels>(
      this.db.workspaceId,
      'transaction-labels',
      row.id,
      row.labels_ciphertext,
    );
  }

  private readEvidence(rows: StoredSourceEvidence[]) {
    return Promise.all(rows.map((row) => readSourceEvidence(this.db, row)));
  }

  private async withReconciliation(row: Record<string, any>, evidence: SourceEvidence[]) {
    const date = isoDate(row.transaction_date);
    const amount_minor = await readTransactionAmount(this.db, row as StoredTransactionAmount);
    return {
      ...row,
      amount_minor,
      amount_ciphertext: null,
      reconciled: evidence.some(
        (source) =>
          ['account_statement', 'benefit_statement', 'settlement'].includes(source.reportType) &&
          source.amount === Number(amount_minor) &&
          (source.date === date || source.originDate === date),
      ),
    };
  }

  private async resource(row: Record<string, any>) {
    const description = await readTransactionDescription(
      this.db,
      row.id,
      row.description,
      row.description_ciphertext,
    );
    const amount_minor = await readTransactionAmount(this.db, row as StoredTransactionAmount);
    const mapped = {
      ...row,
      description,
      amount_minor,
      ...(row.benefit_deferral != null
        ? { reporting_date: reportingDate({ ...row, amount_minor }) }
        : {}),
    };
    if (!row.labels_ciphertext) return transactionResource(mapped);
    const labels = await this.readLabels({
      id: row.id,
      merchant: row.merchant,
      counterparty: row.counterparty,
      labels_ciphertext: row.labels_ciphertext,
    });
    return transactionResource({ ...mapped, ...labels });
  }

  async migrateTransactionLabels(encrypted: boolean) {
    const crypto = this.crypto;
    if (!crypto) throw new Error('Financial crypto is required to migrate transaction labels.');
    const rows = await this.db.query<
      LedgerLabels & {
        id: string;
        labels_ciphertext: FinancialEnvelope | null;
      }
    >(
      `SELECT id,merchant,counterparty,labels_ciphertext FROM wallet.transactions
       WHERE workspace_id=wallet.current_workspace_id() AND financial_ciphertext IS NULL
         AND (labels_ciphertext IS NOT NULL)<>$1
         AND (labels_ciphertext IS NOT NULL OR merchant IS NOT NULL OR counterparty IS NOT NULL)
       ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
      [encrypted],
    );
    for (const row of rows) {
      const labels = await this.readLabels(row);
      const ciphertext = encrypted
        ? await crypto.encrypt(this.db.workspaceId, 'transaction-labels', row.id, labels)
        : null;
      await this.db.query(
        'UPDATE wallet.transactions SET merchant=$2,counterparty=$3,labels_ciphertext=$4 WHERE id=$1',
        [
          row.id,
          encrypted ? null : labels.merchant,
          encrypted ? null : labels.counterparty,
          ciphertext,
        ],
      );
    }
    return rows.length;
  }

  async migrateReversedTransactions(encrypted: boolean) {
    const crypto = this.crypto;
    if (!crypto) throw new Error('Financial crypto is required to migrate reversed transactions.');
    type FinancialFields = {
      description: string;
      amount_minor: string | number;
      balance_adjustment: Record<string, unknown> | null;
      merchant: string | null;
      counterparty: string | null;
    };
    const rows = await this.db.query<
      FinancialFields & {
        labels_ciphertext: FinancialEnvelope | null;
        description_ciphertext: FinancialEnvelope | null;
        amount_ciphertext: FinancialEnvelope | null;
        id: string;
        financial_ciphertext: FinancialEnvelope | null;
      }
    >(
      `SELECT id,description,amount_minor,balance_adjustment,merchant,counterparty,financial_ciphertext,labels_ciphertext,description_ciphertext,amount_ciphertext
       FROM wallet.transactions WHERE workspace_id=wallet.current_workspace_id()
         AND reversed_at IS NOT NULL AND (financial_ciphertext IS NOT NULL)<>$1
       ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
      [encrypted],
    );
    for (const {
      id,
      financial_ciphertext,
      labels_ciphertext,
      description_ciphertext,
      amount_ciphertext,
      ...fields
    } of rows) {
      const labels = await this.readLabels({ id, labels_ciphertext, ...fields });
      const ciphertext = encrypted
        ? await crypto.encrypt(this.db.workspaceId, 'reversed-transaction', id, {
            ...fields,
            ...labels,
            amount_minor: (
              await readTransactionAmount(this.db, {
                id,
                amount_minor: fields.amount_minor,
                amount_ciphertext,
              })
            ).toString(),
            description: await readTransactionDescription(
              this.db,
              id,
              fields.description,
              description_ciphertext,
            ),
          })
        : null;
      const plain = financial_ciphertext
        ? await crypto.decrypt<FinancialFields>(
            this.db.workspaceId,
            'reversed-transaction',
            id,
            financial_ciphertext,
          )
        : null;
      await this.db.query(
        `UPDATE wallet.transactions SET description=$2,amount_minor=$3,balance_adjustment=$4,
         merchant=$5,counterparty=$6,financial_ciphertext=$7,labels_ciphertext=NULL,description_ciphertext=NULL,amount_ciphertext=NULL WHERE id=$1`,
        [
          id,
          plain?.description ?? null,
          plain?.amount_minor ?? null,
          plain?.balance_adjustment ?? null,
          plain?.merchant ?? null,
          plain?.counterparty ?? null,
          ciphertext,
        ],
      );
    }
    return rows.length;
  }

  async commitmentEntries(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.db.query(
      `SELECT * FROM wallet.transactions WHERE user_id=$1 AND id=ANY($2::uuid[]) AND reversed_at IS NULL AND refund_of_id IS NULL AND balance_adjustment IS NULL AND transfer_group_id IS NULL AND transaction_type IN ('income','expense') AND managed_kind IS NULL`,
      [this.db.userId, ids],
    );
    return Promise.all(rows.map((row) => this.resource(row)));
  }
  async commitmentCandidates(accountId: string, from: string, to: string) {
    const rows = await this.db.query(
      `SELECT * FROM wallet.transactions WHERE user_id=$1 AND account_id=$2 AND transaction_date BETWEEN $3 AND $4 AND reversed_at IS NULL AND refund_of_id IS NULL AND balance_adjustment IS NULL AND transfer_group_id IS NULL AND transaction_type IN ('income','expense') AND managed_kind IS NULL ORDER BY transaction_date DESC,id LIMIT 100`,
      [this.db.userId, accountId, from, to],
    );
    return Promise.all(rows.map((row) => this.resource(row)));
  }
  async managedEntries(ids: string[]) {
    if (!ids.length) return [];
    return Promise.all(
      (
        await this.db.query(
          `SELECT t.*,coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'amount_minor',r.amount_minor::text,'amount_ciphertext',r.amount_ciphertext)) FROM wallet.transactions r WHERE r.refund_of_id=t.id AND r.reversed_at IS NULL),'[]'::jsonb) AS refunds FROM wallet.transactions t WHERE user_id=$1 AND id=ANY($2::uuid[]) AND reversed_at IS NULL`,
          [this.db.userId, ids],
        )
      ).map(async (row) => ({
        ...(await this.resource(row)),
        refundedAmount: Number(await sumTransactionAmounts(this.db, row.refunds, true)),
      })),
    );
  }
  async managedCandidates(
    accountId: string,
    from: string,
    to: string,
    direction: 'income' | 'expense',
  ) {
    const matches = [];
    let cursor: [string, string] | null = null;
    while (matches.length < 100) {
      const rows: Record<string, any>[] = await this.db.query(
        `SELECT t.*,coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'amount_minor',r.amount_minor::text,'amount_ciphertext',r.amount_ciphertext))
          FROM wallet.transactions r WHERE r.refund_of_id=t.id AND r.reversed_at IS NULL),'[]'::jsonb) AS refunds
        FROM wallet.transactions t WHERE t.user_id=$1 AND t.account_id=$2 AND t.transaction_date BETWEEN $3 AND $4
          AND t.reversed_at IS NULL AND t.managed_kind IS NULL AND t.refund_of_id IS NULL AND t.balance_adjustment IS NULL AND t.transfer_group_id IS NULL
          AND ${
            direction === 'income'
              ? "t.transaction_type IN ('income','transfer') AND (t.amount_minor>0 OR t.amount_ciphertext IS NOT NULL)"
              : "t.transaction_type IN ('expense','transfer','unclassified') AND (t.amount_minor<0 OR t.amount_ciphertext IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM wallet.transactions r WHERE r.refund_of_id=t.id AND r.reversed_at IS NULL)"
          }
          AND NOT EXISTS(SELECT 1 FROM wallet.transaction_claims c WHERE c.user_id=t.user_id AND c.workspace_id=t.workspace_id AND c.transaction_id=t.id)
          AND ($5::date IS NULL OR (t.transaction_date < $5 OR (t.transaction_date=$5 AND t.id>$6::uuid)))
        ORDER BY t.transaction_date DESC,t.id LIMIT 100`,
        [this.db.userId, accountId, from, to, cursor?.[0] ?? null, cursor?.[1] ?? null],
      );
      for (const row of rows) {
        const amount = await readTransactionAmount(this.db, row as StoredTransactionAmount);
        if (direction === 'income' ? amount <= 0n : amount >= 0n) continue;
        matches.push({
          ...(await this.resource({ ...row, amount_minor: amount, amount_ciphertext: null })),
          refundedAmount: Number(await sumTransactionAmounts(this.db, row.refunds, true)),
        });
        if (matches.length === 100) break;
      }
      if (rows.length < 100) break;
      const last = rows[rows.length - 1];
      cursor = [isoDate(last.transaction_date), last.id];
    }
    return matches;
  }
  async claimEntry(id: string, purpose: string, ownerKey: string) {
    const rows = await this.db.query(
      `INSERT INTO wallet.transaction_claims(user_id,transaction_id,purpose,owner_key) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,workspace_id,transaction_id) DO UPDATE SET purpose=EXCLUDED.purpose WHERE transaction_claims.owner_key=EXCLUDED.owner_key AND transaction_claims.purpose=EXCLUDED.purpose RETURNING transaction_id`,
      [this.db.userId, id, purpose, ownerKey],
    );
    if (!rows.length)
      throw new ConflictException(
        'Este lançamento já está vinculado a outro compromisso ou módulo.',
      );
  }
  async releaseEntry(id: string, ownerKey: string) {
    await this.db.query(
      'DELETE FROM wallet.transaction_claims WHERE user_id=$1 AND transaction_id=$2 AND owner_key=$3',
      [this.db.userId, id, ownerKey],
    );
  }
  async attachPocketGroup(id: string, groupId: string) {
    const rows = await this.db.query(
      `UPDATE wallet.transactions t SET transfer_group_id=$3,version=version+1,updated_at=now()
       WHERE t.user_id=$1 AND t.id=$2 AND t.transfer_group_id IS NULL
         AND NOT EXISTS(SELECT 1 FROM wallet.transaction_claims c
           WHERE c.user_id=t.user_id AND c.workspace_id=t.workspace_id AND c.transaction_id=t.id)
       RETURNING t.id`,
      [this.db.userId, id, groupId],
    );
    if (!rows.length) throw new ConflictException('Esta movimentação já possui um vínculo.');
  }

  async convertManagedDebit(id: string, groupId: string, kind: string) {
    return this.db.runTransactionAction('transaction_classified', async () => {
      await this.db.query(
        "UPDATE wallet.transactions SET transaction_type='transfer',category_id=NULL,classification_rule_id=NULL,transfer_group_id=$3,managed_kind=$4,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2",
        [this.db.userId, id, groupId, kind],
      );
    });
  }
  async detachManagedDebit(
    id: string,
    original?: { transactionType: string; categoryId: string | null } | null,
  ) {
    return this.db.runTransactionAction('transaction_classified', async () => {
      await this.db.query(
        'UPDATE wallet.transactions SET transfer_group_id=NULL,managed_kind=NULL,transaction_type=CASE WHEN $5 THEN $3 ELSE transaction_type END,category_id=CASE WHEN $5 THEN $4 ELSE category_id END,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2',
        [
          this.db.userId,
          id,
          original?.transactionType ?? null,
          original?.categoryId ?? null,
          !!original,
        ],
      );
    });
  }
  async setManagedCategory(ids: string[], categoryId: string | null, kind: string) {
    return this.db.runTransactionAction('transaction_classified', async () => {
      await this.db.query(
        'UPDATE wallet.transactions SET category_id=$3,version=version+1,updated_at=now() WHERE user_id=$1 AND (id=ANY($2::uuid[]) OR refund_of_id=ANY($2::uuid[])) AND managed_kind=$4 AND reversed_at IS NULL',
        [this.db.userId, ids, categoryId, kind],
      );
    });
  }
  async setManagedKind(id: string, kind: string | null) {
    await this.db.query(
      'UPDATE wallet.transactions SET managed_kind=$3,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2',
      [this.db.userId, id, kind],
    );
  }
  async exportRecords() {
    const rows = await this.db.query(
      `SELECT t.*, ${evidenceSql('t')} AS source_evidence FROM wallet.transactions t WHERE user_id=$1 AND reversed_at IS NULL ORDER BY transaction_date,id`,
      [this.db.userId],
    );
    return Promise.all(
      rows.map(async (row) => {
        const sourceEvidence = await this.readEvidence(row.source_evidence);
        return {
          ...(await this.resource(await this.withReconciliation(row, sourceEvidence))),
          balanceBasisIncluded: row.balance_basis_included,
          sourceEvidence,
        };
      }),
    );
  }
  private async protectedCounterpartyMatches(accountId: string, preview?: RulePreview) {
    const sources = await this.db.query<StoredSourceEvidence & { transaction_id: string }>(
      `SELECT s.account_id,s.source_key,s.source_data,s.source_ciphertext,s.transaction_id
      FROM wallet.transaction_sources s JOIN wallet.transactions t ON t.id=s.transaction_id
      WHERE s.user_id=$1 AND s.account_id=$2 AND s.source_ciphertext IS NOT NULL
        AND t.counterparty_id IS NULL AND t.reversed_at IS NULL`,
      [this.db.userId, accountId],
    );
    const transactions = await this.db.query<{
      id: string;
      source_kind: string;
      description: string;
      description_ciphertext: object;
    }>(
      `SELECT id,source_kind,description,description_ciphertext FROM wallet.transactions
      WHERE user_id=$1 AND account_id=$2 AND description_ciphertext IS NOT NULL
        AND counterparty_id IS NULL AND reversed_at IS NULL`,
      [this.db.userId, accountId],
    );
    if (!sources.length && !transactions.length) return '[]';
    const identifiers = await this.db.query<{
      source_kind: string;
      identifier_kind: 'description' | 'store_id';
      value: string;
      counterparty_id: string;
    }>(
      `SELECT i.source_kind,i.identifier_kind,i.value,i.counterparty_id
      FROM wallet.counterparty_identifiers i JOIN wallet.counterparties c ON c.id=i.counterparty_id
      WHERE i.user_id=$1 AND i.account_id=$2 AND i.enabled AND c.enabled`,
      [this.db.userId, accountId],
    );
    if (preview?.value)
      identifiers.push({
        source_kind: preview.sourceKind,
        identifier_kind: preview.identifierKind,
        value: preview.value,
        counterparty_id: preview.counterpartyId,
      });
    const aliases = new Map<string, Set<string>>();
    for (const { source_kind, identifier_kind, value, counterparty_id } of identifiers) {
      const key = JSON.stringify([
        source_kind,
        identifier_kind,
        comparableCounterpartyIdentifier(value, identifier_kind),
      ]);
      const matches = aliases.get(key) ?? new Set<string>();
      matches.add(counterparty_id);
      aliases.set(key, matches);
    }
    const matches: { id: string; counterparty_id: string }[] = [];
    const match = (
      id: string,
      sourceKind: string,
      kind: 'description' | 'store_id',
      value?: string,
    ) => {
      if (!value) return;
      const key = JSON.stringify([sourceKind, kind, comparableCounterpartyIdentifier(value, kind)]);
      for (const counterparty_id of aliases.get(key) ?? []) matches.push({ id, counterparty_id });
    };
    for (const row of transactions) {
      const description = await readTransactionDescription(
        this.db,
        row.id,
        row.description,
        row.description_ciphertext,
      );
      match(row.id, row.source_kind, 'description', description);
    }
    for (const row of sources) {
      const source = await readSourceEvidence(this.db, row);
      match(row.transaction_id, source.reportType, 'description', source.description);
      if (source.reportType === 'settlement')
        match(row.transaction_id, source.reportType, 'store_id', source.storeId);
    }
    return JSON.stringify(matches);
  }

  async applyCounterpartyRelation(accountId: string, counterpartyId: string) {
    const rows = await this.db.query(
      `${recognizedCounterpartiesSql('$4')}
      UPDATE wallet.transactions t SET counterparty_id=$3,version=t.version+1,updated_at=now()
      WHERE t.user_id=$1 AND t.account_id=$2 AND t.counterparty_id IS NULL AND t.reversed_at IS NULL
        AND t.transaction_type IN ('income','expense') AND t.refund_of_id IS NULL
        AND t.balance_adjustment IS NULL AND t.transfer_group_id IS NULL
        AND EXISTS(SELECT 1 FROM recognized x WHERE x.id=t.id AND x.counterparty_id=$3)
      RETURNING t.id`,
      [
        this.db.userId,
        accountId,
        counterpartyId,
        await this.protectedCounterpartyMatches(accountId),
      ],
    );
    return rows.length;
  }
  async applyClassificationRule(
    rule: import('../../../core/integration/index.js').ClassificationRule,
  ) {
    return this.db.runTransactionAction('transaction_classified', () =>
      this.classificationImpact(rule),
    );
  }
  async classificationImpact(
    rule: RulePreview | import('../../../core/integration/index.js').ClassificationRule,
  ) {
    const preview = 'value' in rule ? rule : undefined;
    const sql = preview
      ? 'SELECT count(*)::int AS total FROM wallet.transactions t'
      : "UPDATE wallet.transactions t SET counterparty_id=$3,category_id=$4,classification_rule_id=$5,category_origin='rule',version=t.version+1,updated_at=now()";
    const rows = await this.db.query(
      `
    ${recognizedCounterpartiesSql('$7', !!preview)}
    ${sql}
    WHERE t.user_id=$1 AND t.account_id=$2 AND t.transaction_type=$6 AND t.reversed_at IS NULL
      AND t.refund_of_id IS NULL AND t.balance_adjustment IS NULL AND t.transfer_group_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM wallet.transactions r WHERE r.refund_of_id=t.id AND r.reversed_at IS NULL)
      AND NOT t.category_choice_explicit AND (
        t.category_id IS NULL OR t.classification_rule_id IS NOT NULL OR t.category_origin IN ('bank','history','default') OR
        (t.source_kind IN ('account_statement','benefit_statement') AND t.managed_kind IS NULL AND (
          EXISTS (SELECT 1 FROM wallet.financial_accounts a WHERE a.id=t.account_id AND a.user_id=t.user_id
            AND t.category_id=CASE WHEN t.transaction_type='expense' THEN a.default_expense_category_id ELSE a.default_income_category_id END)
          OR (t.transaction_type='expense' AND EXISTS (SELECT 1 FROM wallet.categories c
            WHERE c.id=t.category_id AND c.user_id=t.user_id AND c.workspace_import_default))
        ))
      )
      AND (t.counterparty_id=$3 OR (t.counterparty_id IS NULL AND EXISTS(SELECT 1 FROM recognized x WHERE x.id=t.id AND x.counterparty_id=$3)))
      AND (t.category_id IS DISTINCT FROM $4 OR t.counterparty_id IS DISTINCT FROM $3 OR t.classification_rule_id IS DISTINCT FROM $5)
    ${preview ? 'AND t.id IS DISTINCT FROM $11::uuid' : 'RETURNING t.id'}`,
      [
        this.db.userId,
        rule.accountId,
        rule.counterpartyId,
        rule.categoryId,
        rule.id,
        rule.transactionType,
        await this.protectedCounterpartyMatches(rule.accountId, preview),
        ...(preview
          ? [preview.sourceKind, preview.identifierKind, preview.value, preview.excludeId ?? null]
          : []),
      ],
    );
    return { updated: preview ? Number(rows[0].total) : rows.length };
  }
  async evidence(id: string) {
    const rows = await this.db.query<StoredSourceEvidence>(
      'SELECT account_id,source_key,source_data,source_ciphertext FROM wallet.transaction_sources WHERE user_id=$1 AND transaction_id=$2',
      [this.db.userId, id],
    );
    return this.readEvidence(rows);
  }
  async bindCounterparty(id: string, agent: string) {
    await this.db.query(
      'UPDATE wallet.transactions SET counterparty_id=$3 WHERE user_id=$1 AND id=$2 AND counterparty_id IS NULL',
      [this.db.userId, id, agent],
    );
  }
  async recordEvidence(transactionId: string, accountId: string, evidence: SourceEvidence) {
    const key = sourceEvidenceKey(evidence);
    const recordId = sourceEvidenceRecordId(accountId, key);
    await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      JSON.stringify([this.db.workspaceId, 'source-evidence', recordId]),
    ]);
    const [existing] = await this.db.query<StoredSourceEvidence>(
      `SELECT account_id,source_key,source_data,source_ciphertext FROM wallet.transaction_sources
       WHERE user_id=$1 AND account_id=$2 AND source_key=$3 FOR UPDATE`,
      [this.db.userId, accountId, key],
    );
    const previous = existing ? await readSourceEvidence(this.db, existing) : null;
    const merged = { ...previous, ...evidence };
    const stored = await this.db.prepareProtectedPayload('source-evidence', recordId, merged);
    const inserted = await this.db.query(
      `INSERT INTO wallet.transaction_sources(user_id,account_id,transaction_id,source_key,source_data,source_ciphertext) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(user_id,workspace_id,account_id,source_key) DO UPDATE SET transaction_id=excluded.transaction_id,source_data=excluded.source_data,source_ciphertext=excluded.source_ciphertext
      WHERE wallet.transaction_sources.transaction_id=excluded.transaction_id
      OR EXISTS(SELECT 1 FROM wallet.transactions t WHERE t.id=wallet.transaction_sources.transaction_id AND t.reversed_at IS NOT NULL) RETURNING transaction_id`,
      [
        this.db.userId,
        accountId,
        transactionId,
        key,
        stored.ciphertext ? sourceEvidenceMetadata(merged) : merged,
        stored.ciphertext,
      ],
    );
    if (!inserted.length)
      throw new ConflictException('A operação externa já está vinculada a outro lançamento.');
    if (evidence.reportType === 'settlement')
      await this.db.query(
        'UPDATE wallet.transactions SET source_operation_id=coalesce(source_operation_id,$3) WHERE user_id=$1 AND id=$2',
        [this.db.userId, transactionId, evidence.reference],
      );
  }
  async attachRefund(
    id: string,
    original: { id: string; transactionType: string; categoryId: string | null },
  ) {
    return this.db.runTransactionAction('refund_recorded', async () => {
      await this.db.query(
        'UPDATE wallet.transactions SET refund_of_id=$3,transaction_type=$4,category_id=$5,version=version+1 WHERE user_id=$1 AND id=$2',
        [this.db.userId, id, original.id, original.transactionType, original.categoryId],
      );
    });
  }
  async refundedAmount(id: string) {
    const rows = await this.db.query<StoredTransactionAmount>(
      'SELECT id,amount_minor,amount_ciphertext FROM wallet.transactions WHERE user_id=$1 AND refund_of_id=$2 AND reversed_at IS NULL',
      [this.db.userId, id],
    );
    return Number(await sumTransactionAmounts(this.db, rows, true));
  }
  async insert(input: TransactionInput) {
    return this.db.runTransactionAction('transaction_created', async () => {
      const id = randomUUID();
      const amount = await this.db.prepareProtectedPayload(
        transactionAmountEntity,
        id,
        String(input.amount),
      );
      const { plain, ciphertext } = await this.db.prepareProtectedPayload(
        transactionDescriptionEntity,
        id,
        input.description.trim(),
      );
      const rows = await this.db.query(
        `INSERT INTO wallet.transactions(id,user_id,account_id,category_id,transaction_date,description,amount_minor,transaction_type,source_operation_id,import_batch_id,source_row,transfer_group_id,balance_adjustment,refund_of_id,counterparty_id,classification_rule_id,source_kind,balance_basis_included,managed_kind,category_choice_explicit,description_ciphertext,amount_ciphertext,category_origin) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING *`,
        [
          id,
          this.db.userId,
          input.accountId,
          input.categoryId ?? null,
          input.transactionDate,
          plain,
          amount.plain,
          input.transactionType,
          input.sourceOperationId ?? null,
          input.importBatchId ?? null,
          input.sourceRow ?? null,
          input.transferGroupId ?? null,
          input.balanceAdjustment ? JSON.stringify(input.balanceAdjustment) : null,
          input.refundOfId ?? null,
          input.counterpartyId ?? null,
          input.classificationRuleId ?? null,
          input.sourceKind ?? 'manual',
          input.balanceBasisIncluded ?? false,
          input.managedKind ?? null,
          input.categoryChoiceExplicit ?? false,
          ciphertext,
          amount.ciphertext,
          input.categoryId ? (input.categoryOrigin ?? null) : null,
        ],
      );
      return this.resource(rows[0]);
    });
  }
  async find(id: string, lock = false) {
    const rows = await this.db.query(
      `SELECT *,${cardPaymentSql()} AS card_payment,${benefitDeferralSql()} AS benefit_deferral,${evidenceSql()} AS source_evidence FROM wallet.transactions WHERE user_id=$1 AND id=$2 AND reversed_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
      [this.db.userId, id],
    );
    const [row] = rows;
    return row
      ? this.resource(
          await this.withReconciliation(row, await this.readEvidence(row.source_evidence)),
        )
      : null;
  }
  async list(filter: LedgerFilter) {
    const values: unknown[] = [this.db.userId];
    const where = ['user_id=$1', 'reversed_at IS NULL'];
    const add = (expression: string, value: unknown) => {
      values.push(value);
      where.push(expression.replace('?', `$${values.length}`));
    };
    if (filter.from) {
      add("transaction_date >= (?::date - interval '1 month')", filter.from);
    }
    if (filter.to) {
      add('transaction_date<?', filter.to);
    }
    if (filter.accountId) add('account_id=?', filter.accountId);
    if (filter.categoryId) add('category_id=?', filter.categoryId);
    if (filter.type) add('transaction_type=?', filter.type);
    if (filter.search)
      add('(description_ciphertext IS NOT NULL OR description ILIKE ?)', `%${filter.search}%`);
    const search = filter.search ? descriptionSearch(filter.search) : null;
    if (filter.cursor) {
      const cursor = JSON.parse(Buffer.from(filter.cursor, 'base64url').toString());
      values.push(cursor.slice(0, 10), cursor.slice(10));
      where.push(`(transaction_date,id) < ($${values.length - 1}::date,$${values.length}::uuid)`);
    }
    const pageSize = filter.limit + 1;
    const matches: Awaited<ReturnType<LedgerRepository['resource']>>[] = [];
    let scanCursor: [string, string] | null = null;
    while (matches.length < pageSize) {
      const scanWhere: string = scanCursor
        ? ` AND (transaction_date,id) < ($${values.length + 2}::date,$${values.length + 3}::uuid)`
        : '';
      const rows: Record<string, any>[] = await this.db.query(
        `SELECT *,${cardPaymentSql()} AS card_payment,${benefitDeferralSql()} AS benefit_deferral,
         ${evidenceSql()} AS source_evidence FROM wallet.transactions WHERE ${where.join(' AND ')}${scanWhere}
         ORDER BY transaction_date DESC,id DESC LIMIT $${values.length + 1}`,
        [...values, pageSize, ...(scanCursor ?? [])],
      );
      for (const row of rows) {
        if (
          search &&
          row.description_ciphertext &&
          !search(
            await readTransactionDescription(
              this.db,
              row.id,
              row.description,
              row.description_ciphertext,
            ),
          )
        )
          continue;
        const hydrated = await this.withReconciliation(
          row,
          await this.readEvidence(row.source_evidence),
        );
        const day = reportingDate(hydrated);
        if ((filter.from && day < filter.from) || (filter.to && day >= filter.to)) continue;
        if (!filter.reconciliation || hydrated.reconciled === (filter.reconciliation !== 'pending'))
          matches.push(await this.resource(hydrated));
        if (matches.length === pageSize) break;
      }
      if (rows.length < pageSize) break;
      const lastScanned = rows[rows.length - 1];
      scanCursor = [isoDate(lastScanned.transaction_date), lastScanned.id];
    }
    const items = matches.slice(0, filter.limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        matches.length > filter.limit && last
          ? Buffer.from(JSON.stringify(last.transactionDate + last.id)).toString('base64url')
          : null,
    };
  }
  async update(id: string, input: TransactionInput) {
    return this.db.runTransactionAction('transaction_updated', async () => {
      const amount = await this.db.prepareProtectedPayload(
        transactionAmountEntity,
        id,
        String(input.amount),
      );
      const { plain, ciphertext } = await this.db.prepareProtectedPayload(
        transactionDescriptionEntity,
        id,
        input.description.trim(),
      );
      await this.db.query(
        `UPDATE wallet.transactions SET category_origin=CASE WHEN category_id IS NOT DISTINCT FROM $3 THEN category_origin END,category_id=$3,transaction_date=$4,description=$5,amount_minor=$6,transaction_type=$7,counterparty_id=$8,classification_rule_id=$9,category_choice_explicit=$10,description_ciphertext=$11,amount_ciphertext=$12,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2`,
        [
          this.db.userId,
          id,
          input.categoryId ?? null,
          input.transactionDate,
          plain,
          amount.plain,
          input.transactionType,
          input.counterpartyId ?? null,
          input.classificationRuleId ?? null,
          input.categoryChoiceExplicit ?? true,
          ciphertext,
          amount.ciphertext,
        ],
      );
      return this.find(id);
    });
  }
  async transferAccounts(groupId: string) {
    const rows = await this.db.query(
      'SELECT DISTINCT account_id FROM wallet.transactions WHERE user_id=$1 AND transfer_group_id=$2 ORDER BY account_id',
      [this.db.userId, groupId],
    );
    return rows.map((row) => row.account_id as string);
  }
  async reverse(id: string, groupId?: string | null) {
    return this.db.runTransactionAction('transaction_reversed', async () => {
      await this.db.query(
        `UPDATE wallet.transactions SET reversed_at=now(),version=version+1 WHERE user_id=$1 AND ${groupId ? 'transfer_group_id' : 'id'}=$2 AND reversed_at IS NULL`,
        [this.db.userId, groupId ?? id],
      );
    });
  }
  async createTransferGroup(pocketImport = false) {
    const id = randomUUID();
    await this.db.query(
      'INSERT INTO wallet.transfer_groups(id,user_id,pocket_import) VALUES($1,$2,$3)',
      [id, this.db.userId, pocketImport],
    );
    return id;
  }
  async hasFutureEntries(accountId: string, date: string) {
    const rows = await this.db.query(
      'SELECT 1 FROM wallet.transactions WHERE user_id=$1 AND account_id=$2 AND reversed_at IS NULL AND transaction_date>$3 LIMIT 1',
      [this.db.userId, accountId, date],
    );
    return rows.length > 0;
  }
  async balanceBefore(accountId: string, date: string) {
    const totals = await readAccountDailyTotals(this.db, [accountId], date);
    return Number(totals.get(accountId) ?? 0n);
  }
  async budgetActivity(
    from: string,
    to: string,
  ): Promise<import('../../../core/integration/index.js').BudgetActivity[]> {
    return (await this.budgetActivities([{ from, to }]))[0].activity;
  }
  async budgetActivities(periods: { from: string; to: string }[]) {
    if (!periods.length) return [];
    const from = periods.map((period) => period.from).sort()[0];
    const to = periods
      .map((period) => period.to)
      .sort()
      .at(-1)!;
    const [rows, accounts, transfers] = await Promise.all([
      readDailyTotals(this.db, null, to, from.slice(0, 7) + '-01'),
      this.db.query<{ id: string; type: string; benefit_credit_month: string }>(
        'SELECT id,type,benefit_credit_month FROM wallet.financial_accounts WHERE user_id=$1',
        [this.db.userId],
      ),
      this.db.query<StoredTransactionAmount & { account_id: string; transaction_date: string }>(
        `SELECT t.id,t.amount_minor,t.amount_ciphertext,t.account_id,t.transaction_date
        FROM wallet.transactions t
        WHERE t.user_id=$1 AND t.transaction_type='transfer' AND t.reversed_at IS NULL
          AND t.transaction_date >= $2 AND t.transaction_date < $3
          AND EXISTS(SELECT 1 FROM wallet.transactions other
            JOIN wallet.financial_accounts destination ON destination.id=other.account_id AND destination.workspace_id=other.workspace_id AND destination.user_id=other.user_id
            WHERE other.transfer_group_id=t.transfer_group_id AND other.account_id<>t.account_id AND other.user_id=t.user_id AND other.workspace_id=t.workspace_id AND other.reversed_at IS NULL AND destination.type IN ('reserve','investment'))`,
        [this.db.userId, from, to],
      ),
    ]);
    const deferredAccounts = new Set(
      accounts
        .filter(
          (account) =>
            ['benefit_food', 'benefit_meal'].includes(account.type) &&
            account.benefit_credit_month === 'following',
        )
        .map((account) => account.id),
    );
    const reserveTransfers = await Promise.all(
      transfers.map(async (row) => ({
        accountId: row.account_id,
        day: isoDate(row.transaction_date),
        amount: await readTransactionAmount(this.db, row),
      })),
    );
    return periods.map((period) => {
      const byAccount = new Map<
        string,
        {
          income: bigint;
          expense: bigint;
          transfers: bigint;
          unclassified: bigint;
          reserved: bigint;
          deferredOpening: bigint;
          deferredClosing: bigint;
        }
      >();
      const totalsFor = (accountId: string) => {
        const current = byAccount.get(accountId) ?? {
          income: 0n,
          expense: 0n,
          transfers: 0n,
          unclassified: 0n,
          reserved: 0n,
          deferredOpening: 0n,
          deferredClosing: 0n,
        };
        byAccount.set(accountId, current);
        return current;
      };
      const priorMonth = new Date(period.from.slice(0, 7) + '-01T00:00:00Z');
      priorMonth.setUTCMonth(priorMonth.getUTCMonth() - 1);
      const start = priorMonth.toISOString().slice(0, 10);
      for (const row of rows) {
        if (row.day < start || row.day >= period.to) continue;
        const current = totalsFor(row.accountId);
        const within = row.day >= period.from;
        if (row.type === 'income' && deferredAccounts.has(row.accountId)) {
          if (within) current.income -= row.outflow;
          if (row.nextMonth >= period.from && row.nextMonth < period.to)
            current.income += row.inflow;
          if (row.day < period.from && row.nextMonth >= period.from)
            current.deferredOpening += row.inflow;
          if (row.nextMonth >= period.to) current.deferredClosing += row.inflow;
        } else if (within) {
          if (row.type === 'income') current.income += row.amount;
          if (row.type === 'expense') current.expense -= row.amount;
          if (row.type === 'transfer') current.transfers += row.amount;
          if (row.type === 'unclassified') current.unclassified += row.amount;
        }
      }
      for (const row of reserveTransfers)
        if (row.day >= period.from && row.day < period.to)
          totalsFor(row.accountId).reserved -= row.amount;
      return {
        ...period,
        activity: [...byAccount].map(([accountId, value]) => ({
          accountId,
          income: Number(value.income),
          expense: Number(value.expense),
          transfers: Number(value.transfers),
          unclassified: Number(value.unclassified),
          reserved: Number(value.reserved),
          deferredOpening: Number(value.deferredOpening),
          deferredClosing: Number(value.deferredClosing),
        })),
      };
    });
  }
  private async reportTotals(from: string, to: string) {
    const [rows, accounts, categories] = await Promise.all([
      readDailyTotals(this.db, null, to, from),
      this.db.query<{ id: string; type: string; benefit_credit_month: string }>(
        'SELECT id,type,benefit_credit_month FROM wallet.financial_accounts WHERE user_id=$1',
        [this.db.userId],
      ),
      this.db.query<{
        id: string;
        name: string;
        group_id: string | null;
        group_name: string | null;
      }>(
        `SELECT c.id,c.name,g.id AS group_id,g.name AS group_name FROM wallet.categories c
         LEFT JOIN wallet.category_groups g ON g.id=c.group_id
         WHERE c.user_id=$1 AND c.type='expense'`,
        [this.db.userId],
      ),
    ]);
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const categoryById = new Map(categories.map((category) => [category.id, category]));
    return rows.map((row) => {
      const account = accountById.get(row.accountId);
      const category = row.categoryId ? categoryById.get(row.categoryId) : undefined;
      const benefit = account?.type === 'benefit_food' || account?.type === 'benefit_meal';
      const reportingDate =
        benefit &&
        account?.benefit_credit_month === 'following' &&
        row.type === 'income' &&
        row.amount > 0n
          ? row.nextMonth
          : row.day;
      return {
        ...row,
        reportingDate,
        benefit,
        card: account?.type === 'credit_card',
        expenseCategoryId: category?.id ?? null,
        categoryName: category?.name ?? 'Outros',
        groupId: category?.group_id ?? null,
        groupName: category?.group_name ?? null,
      };
    });
  }

  async monthlySummary(from: string, to: string) {
    const rows = await this.reportTotals(from, to);
    const months = new Map<
      string,
      { income: bigint; expense: bigint; count: bigint; unclassified: bigint }
    >();
    const month = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
    const last = new Date(`${to.slice(0, 7)}-01T00:00:00Z`);
    last.setUTCMonth(last.getUTCMonth() - 1);
    for (; month <= last; month.setUTCMonth(month.getUTCMonth() + 1)) {
      months.set(month.toISOString().slice(0, 7), {
        income: 0n,
        expense: 0n,
        count: 0n,
        unclassified: 0n,
      });
    }
    for (const row of rows) {
      if (row.reportingDate < from || row.reportingDate >= to) continue;
      const total = months.get(row.reportingDate.slice(0, 7));
      if (!total) continue;
      if (row.type === 'income') total.income += row.amount;
      if (row.type === 'expense') total.expense -= row.amount;
      if (row.type === 'income' || row.type === 'expense') total.count += row.count;
      if (row.type === 'unclassified') total.unclassified += row.count;
    }
    return [...months].map(([month, total]) => ({
      month,
      income: exactAmount(Number(total.income)),
      expense: exactAmount(Number(total.expense)),
      count: Number(total.count),
      unclassified: Number(total.unclassified),
    }));
  }

  async summary(from: string, to: string) {
    const rows = await this.reportTotals(from, to);
    const categories = new Map<
      string | null,
      { name: string; groupName: string | null; amount: bigint; count: bigint }
    >();
    const groups = new Map<string | null, { name: string; amount: bigint; count: bigint }>();
    let income = 0n,
      expense = 0n,
      unclassified = 0n;
    for (const row of rows) {
      if (row.reportingDate >= from && row.reportingDate < to) {
        if (row.type === 'income') income += row.amount;
        if (row.type === 'expense') expense -= row.amount;
        if (row.type === 'unclassified') unclassified += row.count;
      }
      if (row.type !== 'expense' || row.day < from || row.day >= to) continue;
      const category = categories.get(row.expenseCategoryId) ?? {
        name: row.categoryName,
        groupName: row.groupName,
        amount: 0n,
        count: 0n,
      };
      category.amount -= row.amount;
      category.count += row.count;
      categories.set(row.expenseCategoryId, category);
      const group = groups.get(row.groupId) ?? {
        name: row.groupName ?? 'Outros',
        amount: 0n,
        count: 0n,
      };
      group.amount -= row.amount;
      group.count += row.count;
      groups.set(row.groupId, group);
    }
    const sortTotals = (
      [leftId, left]: [string | null, { amount: bigint; name: string }],
      [rightId, right]: [string | null, { amount: bigint; name: string }],
    ) =>
      left.amount === right.amount
        ? left.name.localeCompare(right.name) ||
          (leftId === null ? 1 : rightId === null ? -1 : leftId.localeCompare(rightId))
        : left.amount > right.amount
          ? -1
          : 1;
    return {
      income: Number(income),
      expense: Number(expense),
      unclassified: Number(unclassified),
      expenseCategories: [...categories].sort(sortTotals).map(([categoryId, category]) => ({
        categoryId,
        name: category.name,
        groupName: category.groupName,
        amount: exactAmount(Number(category.amount)),
        count: Number(category.count),
      })),
      expenseGroups: [...groups].sort(sortTotals).map(([groupId, group]) => ({
        groupId,
        name: group.name,
        amount: Number(group.amount),
        count: Number(group.count),
      })),
    };
  }

  async planningActuals(
    from: string,
    to: string,
    scope: 'all' | 'cash' | 'benefits' = 'all',
    excludeCards = false,
  ): Promise<PlanningActual[]> {
    const totals = new Map<
      string,
      {
        categoryId: string | null;
        type: string;
        amount: bigint;
        count: bigint;
        inflow: bigint;
        outflow: bigint;
      }
    >();
    for (const row of await this.reportTotals(from, to)) {
      if (row.type === 'transfer' || row.reportingDate < from || row.reportingDate >= to) continue;
      if ((excludeCards && row.card) || (scope !== 'all' && row.benefit !== (scope === 'benefits')))
        continue;
      const key = JSON.stringify([row.categoryId, row.type]);
      const total = totals.get(key) ?? {
        categoryId: row.categoryId,
        type: row.type,
        amount: 0n,
        count: 0n,
        inflow: 0n,
        outflow: 0n,
      };
      total.amount += row.amount;
      total.count += row.count;
      total.inflow += row.inflow;
      total.outflow += row.outflow;
      totals.set(key, total);
    }
    return [...totals.values()].map((total) => ({
      categoryId: total.categoryId,
      type: total.type,
      amount: Number(total.amount),
      count: Number(total.count),
      inflow: Number(total.inflow),
      outflow: Number(total.outflow),
    }));
  }
  async batchEntries(id: string) {
    return this.db.query(
      `SELECT t.id,t.account_id,t.version,t.transfer_group_id,g.pocket_import
       FROM wallet.transactions t LEFT JOIN wallet.transfer_groups g ON g.id=t.transfer_group_id
       WHERE t.user_id=$1 AND t.import_batch_id=$2 AND t.reversed_at IS NULL`,
      [this.db.userId, id],
    );
  }
  async removeBatchEvidence(id: string) {
    await this.db.query(
      `DELETE FROM wallet.transaction_sources s WHERE s.user_id=$1
      AND EXISTS(SELECT 1 FROM wallet.import_items i WHERE i.batch_id=$2 AND i.source_key=s.source_key AND i.linked_transaction_id=s.transaction_id)
      AND NOT EXISTS(SELECT 1 FROM wallet.import_items other JOIN wallet.import_batches b ON b.id=other.batch_id WHERE other.batch_id<>$2 AND b.status='confirmed' AND other.source_key=s.source_key AND other.linked_transaction_id=s.transaction_id)`,
      [this.db.userId, id],
    );
  }
  async reverseBatch(id: string) {
    const refunds = await this.db.query(
      'SELECT 1 FROM wallet.transactions r JOIN wallet.transactions original ON original.id=r.refund_of_id WHERE original.user_id=$1 AND original.import_batch_id=$2 AND original.reversed_at IS NULL AND r.reversed_at IS NULL LIMIT 1',
      [this.db.userId, id],
    );
    if (refunds.length)
      throw new ConflictException(
        'Existem devoluções vinculadas. Desfaça as devoluções antes da operação original.',
      );
    const supported = await this.db.query(
      `SELECT 1 FROM wallet.transactions t JOIN wallet.import_items i ON i.linked_transaction_id=t.id JOIN wallet.import_batches b ON b.id=i.batch_id WHERE t.user_id=$1 AND t.import_batch_id=$2 AND t.reversed_at IS NULL AND b.id<>$2 AND b.status='confirmed' LIMIT 1`,
      [this.db.userId, id],
    );
    if (supported.length)
      throw new ConflictException(
        'Outro arquivo confirmado está vinculado a estes movimentos. Revise os vínculos antes de desfazer.',
      );
    return this.db.runTransactionAction('statement_import_reversed', async () => {
      await this.db.query(
        'UPDATE wallet.transactions SET reversed_at=now(),version=version+1 WHERE user_id=$1 AND import_batch_id=$2 AND reversed_at IS NULL',
        [this.db.userId, id],
      );
    });
  }
}
