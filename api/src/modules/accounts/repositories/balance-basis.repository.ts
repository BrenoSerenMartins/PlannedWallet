import {
  readTransactionAmount,
  sumTransactionAmounts,
  type StoredTransactionAmount,
} from '../../../core/database/transaction-amount.js';
import {
  readSourceEvidence,
  type StoredSourceEvidence,
} from '../../../core/database/source-evidence-storage.js';
import { readImportItem } from '../../../core/database/import-item-payload.js';
import { readImportBalances } from '../../../core/database/import-balances.js';
import { readAccountDailyTotals } from '../../../core/database/account-daily-totals.js';
import { AccountsRepository } from './accounts.repository.js';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';
import { sourceEvidenceKey } from '../../../core/integration/index.js';
import type { BankReference } from '../services/bank-reference.js';
import type { BalanceBasis, BalanceHistory } from '../../../core/integration/index.js';
import { isoDate, exactAmount } from '../../../core/rest/index.js';
const resource = (r: Record<string, any>): BalanceHistory => ({
  id: r.id,
  accountId: r.account_id,
  operation: r.operation,
  previousBase: Number(r.previous_base_minor),
  newBase: Number(r.new_base_minor),
  previousBasis: r.previous_basis,
  newBasis: r.new_basis,
  reason: r.reason,
  details: r.details,
  undoOfId: r.undo_of_id,
  createdAt: new Date(r.created_at).toISOString(),
});
@Injectable()
export class BalanceBasisRepository {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Optional() @Inject(AccountsRepository) private readonly accounts?: AccountsRepository,
  ) {}
  private async historyResource(row: Record<string, any>): Promise<BalanceHistory> {
    if (!row.bases_ciphertext) return resource(row);
    if (!this.accounts)
      throw new Error('Accounts repository is required to read the balance history.');
    const bases = await this.accounts.readHistoryBases(row.id, row.bases_ciphertext);
    return resource({
      ...row,
      previous_base_minor: bases.previousBase,
      new_base_minor: bases.newBase,
      previous_basis: bases.previousBasis ?? row.previous_basis,
      new_basis: bases.newBasis ?? row.new_basis,
      reason: bases.reason ?? row.reason,
      details: bases.details ?? row.details,
    });
  }

  private async historyStorage(event: BalanceHistory, encrypted: boolean) {
    if (!encrypted) return { ...event, ciphertext: null };
    if (!this.accounts)
      throw new Error('Accounts repository is required to write the balance history.');
    const previousBasis = { ...event.previousBasis };
    const newBasis = { ...event.newBasis };
    delete previousBasis.referenceBalance;
    delete newBasis.referenceBalance;
    const { knownSameDayIds } = event.details;
    return {
      previousBase: null,
      newBase: null,
      previousBasis,
      newBasis,
      details: knownSameDayIds === undefined ? {} : { knownSameDayIds },
      reason: 'Histórico protegido',
      ciphertext: await this.accounts.sealHistory(event),
    };
  }

  async migrateHistoryBases(encrypted: boolean) {
    if (!this.accounts)
      throw new Error('Accounts repository is required to migrate the balance history.');
    const rows = await this.db.query(
      `SELECT * FROM wallet.account_balance_history
       WHERE workspace_id=wallet.current_workspace_id()
         AND CASE WHEN $1::boolean THEN NOT details_encrypted ELSE bases_ciphertext IS NOT NULL END
       ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
      [encrypted],
    );
    for (const row of rows) {
      const stored = await this.historyStorage(await this.historyResource(row), encrypted);
      await this.db.query(
        `UPDATE wallet.account_balance_history
         SET previous_base_minor=$2,new_base_minor=$3,bases_ciphertext=$4,previous_basis=$5,
             new_basis=$6,reason=$7,details=$8,details_encrypted=$9 WHERE id=$1`,
        [
          row.id,
          stored.previousBase,
          stored.newBase,
          stored.ciphertext,
          stored.previousBasis,
          stored.newBasis,
          stored.reason,
          stored.details,
          encrypted,
        ],
      );
    }
    return rows.length;
  }

  async state(accountId: string) {
    const [row] = await this.db.query(
      'SELECT * FROM wallet.financial_accounts WHERE user_id=$1 AND id=$2 FOR UPDATE',
      [this.db.userId, accountId],
    );
    if (!row) return null;
    if (row.opening_balance_ciphertext && !this.accounts)
      throw new Error('Accounts repository is required to read the encrypted balance.');
    const base = exactAmount(
      row.opening_balance_ciphertext
        ? await this.accounts!.readOpening(accountId, null, row.opening_balance_ciphertext)
        : Number(row.opening_balance_minor),
    );
    const totals = await readAccountDailyTotals(this.db, [accountId]);
    return {
      id: row.id,
      institution: row.institution,
      base,
      basis: this.accounts
        ? await this.accounts.readBasis(accountId, row.balance_basis)
        : (row.balance_basis as BalanceBasis),
      balance: exactAmount(Number(BigInt(base) + (totals.get(accountId) ?? 0n))),
      version: Number(row.version),
      archived: !!row.archived_at,
    };
  }
  async net(accountId: string, date: string, observed: boolean) {
    const totals = await readAccountDailyTotals(this.db, [accountId], date);
    const rows = observed
      ? await this.db.query<StoredTransactionAmount>(
          `SELECT id,amount_minor,amount_ciphertext FROM wallet.transactions
       WHERE user_id=$1 AND account_id=$2 AND reversed_at IS NULL
         AND transaction_date=$3 AND balance_basis_included`,
          [this.db.userId, accountId, date],
        )
      : [];
    return exactAmount(
      Number((totals.get(accountId) ?? 0n) + (await sumTransactionAmounts(this.db, rows))),
    );
  }
  async unobservedOn(accountId: string, date: string) {
    const rows = await this.db.query<StoredTransactionAmount>(
      `SELECT id,amount_minor,amount_ciphertext FROM wallet.transactions
       WHERE user_id=$1 AND account_id=$2 AND reversed_at IS NULL
         AND transaction_date=$3 AND NOT balance_basis_included`,
      [this.db.userId, accountId, date],
    );
    return exactAmount(Number(await sumTransactionAmounts(this.db, rows)));
  }
  async snapshot(accountId: string, date: string, historical = false) {
    const [future] = await this.db.query(
      'SELECT count(*)::int AS count FROM wallet.transactions WHERE user_id=$1 AND account_id=$2 AND reversed_at IS NULL AND transaction_date>$3',
      [this.db.userId, accountId, date],
    );
    if (!historical && future.count) return false;
    await this.db.query(
      'UPDATE wallet.transactions SET balance_basis_included=transaction_date<=$3 WHERE user_id=$1 AND account_id=$2',
      [this.db.userId, accountId, date],
    );
    return true;
  }
  async write(accountId: string, base: number, basis: BalanceBasis) {
    const [row] = await this.db.query(
      'SELECT opening_balance_ciphertext IS NOT NULL AS encrypted FROM wallet.financial_accounts WHERE user_id=$1 AND id=$2 FOR UPDATE',
      [this.db.userId, accountId],
    );
    if (row?.encrypted && !this.accounts)
      throw new Error('Accounts repository is required to write the encrypted balance.');
    const ciphertext = row?.encrypted ? await this.accounts!.sealOpening(accountId, base) : null;
    const storedBasis = ciphertext ? await this.accounts!.sealBasis(accountId, basis) : basis;
    await this.db.query(
      'UPDATE wallet.financial_accounts SET opening_balance_minor=$3,balance_basis=$4,opening_balance_ciphertext=$5,version=version+1 WHERE user_id=$1 AND id=$2',
      [
        this.db.userId,
        accountId,
        ciphertext ? null : base,
        JSON.stringify(storedBasis),
        ciphertext,
      ],
    );
  }
  async append(event: BalanceHistory) {
    const [account] = await this.db.query(
      'SELECT opening_balance_ciphertext IS NOT NULL AS encrypted FROM wallet.financial_accounts WHERE id=$1 FOR UPDATE',
      [event.accountId],
    );
    const encrypted = Boolean(account?.encrypted);
    const stored = await this.historyStorage(event, encrypted);
    await this.db.query(
      `INSERT INTO wallet.account_balance_history(
        id,user_id,account_id,operation,previous_base_minor,new_base_minor,previous_basis,new_basis,
        reason,details,undo_of_id,created_at,bases_ciphertext,details_encrypted
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        event.id,
        this.db.userId,
        event.accountId,
        event.operation,
        stored.previousBase,
        stored.newBase,
        stored.previousBasis,
        stored.newBasis,
        stored.reason,
        stored.details,
        event.undoOfId,
        event.createdAt,
        stored.ciphertext,
        encrypted,
      ],
    );
    return event;
  }
  async history(accountId?: string, all = false) {
    const rows = await this.db.query(
      `SELECT * FROM wallet.account_balance_history WHERE user_id=$1 ${accountId ? 'AND account_id=$2' : ''} ORDER BY created_at DESC,id DESC ${accountId && !all ? 'LIMIT 100' : ''}`,
      [this.db.userId, ...(accountId ? [accountId] : [])],
    );
    return Promise.all(rows.map((row) => this.historyResource(row)));
  }
  async statement(accountId: string, importId: string) {
    const rows = await this.db.query(
      `SELECT b.id,b.status,b.report_type,b.opening_balance_minor,b.closing_balance_minor,b.amounts_ciphertext,
              i.transaction_date,to_jsonb(i) AS item,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'amount_minor',t.amount_minor::text,'amount_ciphertext',t.amount_ciphertext)) FROM wallet.transactions t WHERE t.account_id=b.account_id
                AND t.reversed_at IS NULL AND t.transaction_date=i.transaction_date
                AND (t.id=i.linked_transaction_id OR (t.import_batch_id=b.id AND t.source_row=i.source_row))), '[]'::jsonb) AS matched_amounts
       FROM wallet.import_batches b JOIN wallet.import_items i ON i.batch_id=b.id
       WHERE b.user_id=$1 AND b.account_id=$2 AND b.id=$3 ORDER BY i.transaction_date`,
      [this.db.userId, accountId, importId],
    );
    const [row] = rows;
    if (!row) return null;
    const checks = await Promise.all(
      rows.map(async (entry) => {
        const item = await readImportItem(this.db, entry.item);
        const amount = BigInt(item.amount_minor);
        if (amount === 0n) return true;
        for (const match of entry.matched_amounts as StoredTransactionAmount[])
          if ((await readTransactionAmount(this.db, match)) === amount) return true;
        return false;
      }),
    );
    const balances = await readImportBalances(this.db, row.id, {
      opening_balance_minor: row.opening_balance_minor,
      closing_balance_minor: row.closing_balance_minor,
      amounts_ciphertext: row.amounts_ciphertext,
    });
    return {
      status: row.status,
      type: row.report_type,
      opening:
        balances.opening_balance_minor === null ? null : Number(balances.opening_balance_minor),
      date: isoDate(row.transaction_date),
      complete: checks.every(Boolean),
    };
  }
  async legacyReferenceAccounts() {
    const rows = await this.db.query(
      `SELECT a.id FROM wallet.financial_accounts a WHERE a.user_id=$1 AND a.institution='mercado_pago' AND a.archived_at IS NULL
      AND (a.balance_basis->>'kind'<>'manual' OR EXISTS(SELECT 1 FROM wallet.import_batches newer JOIN wallet.import_items ni ON ni.batch_id=newer.id WHERE newer.account_id=a.id AND newer.status='confirmed' AND newer.report_type='account_statement' AND ni.transaction_date>(a.balance_basis->>'referenceDate')::date)) AND NOT (a.balance_basis ? 'referencePoint')
      AND EXISTS(SELECT 1 FROM wallet.import_batches b WHERE b.account_id=a.id AND b.status='confirmed' AND b.report_type='account_statement') ORDER BY a.id FOR UPDATE`,
      [this.db.userId],
    );
    return rows.map((row) => row.id as string);
  }
  async bankReferences(accountId: string): Promise<BankReference[]> {
    const rows = await this.db.query(
      `SELECT b.id,b.closed_month,b.opening_balance_minor,b.closing_balance_minor,b.amounts_ciphertext,i.source_row,i.transaction_date,
        to_jsonb(i) AS item,i.source_operation_id,coalesce(linked.id,original.id) AS transaction_id
       FROM wallet.import_batches b JOIN wallet.import_items i ON i.batch_id=b.id
       LEFT JOIN wallet.transactions linked ON linked.id=i.linked_transaction_id AND linked.account_id=b.account_id AND linked.user_id=b.user_id AND linked.reversed_at IS NULL
       LEFT JOIN wallet.transactions original ON original.import_batch_id=b.id AND original.source_row=i.source_row AND original.reversed_at IS NULL
       WHERE b.user_id=$1 AND b.account_id=$2 AND b.status='confirmed' AND b.report_type='account_statement'
         AND b.mapper_version LIKE 'mercado-pago/account-%'
       ORDER BY b.id,i.source_row`,
      [this.db.userId, accountId],
    );
    const batches = new Map<string, typeof rows>();
    for (const row of rows) {
      const batch = batches.get(row.id) ?? [];
      batch.push(row);
      batches.set(row.id, batch);
    }
    const references: BankReference[] = [];
    for (const [importId, items] of batches) {
      const row = items[0];
      const first = await readImportBalances(this.db, importId, {
        opening_balance_minor: row.opening_balance_minor,
        closing_balance_minor: row.closing_balance_minor,
        amounts_ciphertext: row.amounts_ciphertext,
      });
      if (first.opening_balance_minor === null || first.closing_balance_minor === null) continue;
      let balance = BigInt(first.opening_balance_minor),
        previous = '';
      const mapped: BankReference['rows'] = [];
      let valid = true;
      for (const row of items) {
        const source = await readImportItem(this.db, row.item);
        const date = isoDate(row.transaction_date);
        balance += BigInt(source.amount_minor);
        if (
          !row.source_operation_id ||
          source.balance_after_minor === null ||
          balance !== BigInt(source.balance_after_minor) ||
          date < previous
        ) {
          valid = false;
          break;
        }
        previous = date;
        const key = sourceEvidenceKey({
          reportType: 'account_statement',
          reference: row.source_operation_id,
          date,
          amount: Number(source.amount_minor),
          balance: Number(source.balance_after_minor),
          eventType: null,
          timestamp: null,
          installmentNumber: null,
        });
        mapped.push({ date, key, transactionId: row.transaction_id ?? null });
      }
      if (!valid || balance !== BigInt(first.closing_balance_minor)) continue;
      const last = mapped.at(-1)!;
      references.push({
        importId,
        date: last.date,
        key: last.key,
        amount: exactAmount(Number(balance)),
        rows: mapped,
      });
    }
    const official = new Map<string, string>();
    for (const row of rows)
      if (row.closed_month) official.set(isoDate(row.closed_month).slice(0, 7), row.id);
    return references.filter((ref) => {
      const batchId = official.get(ref.date.slice(0, 7));
      return !batchId || batchId === ref.importId;
    });
  }
  async referenceMembers(accountId: string, date: string, keys: string[], ids: string[]) {
    const proof = await this.db.query(
      `SELECT DISTINCT t.id FROM wallet.transactions t JOIN wallet.transaction_sources s ON s.transaction_id=t.id
      WHERE t.user_id=$1 AND t.account_id=$2 AND t.reversed_at IS NULL AND t.transaction_date=$3 AND s.source_key=ANY($4::text[])`,
      [this.db.userId, accountId, date, keys],
    );
    return [...new Set([...ids, ...proof.map((row) => row.id as string)])];
  }
  async coveredMismatch(accountId: string, date: string) {
    const rows = await this.db.query<
      StoredSourceEvidence & {
        transaction_date: string;
        transaction_id: string;
        amount_minor: string | null;
        amount_ciphertext: object | null;
      }
    >(
      `SELECT proof.account_id,proof.source_key,proof.source_data,proof.source_ciphertext,
        t.transaction_date,t.id AS transaction_id,t.amount_minor,t.amount_ciphertext
      FROM wallet.transactions t JOIN wallet.transaction_sources proof ON proof.transaction_id=t.id
      WHERE t.user_id=$1 AND t.account_id=$2 AND t.reversed_at IS NULL
        AND proof.source_data->>'reportType'='account_statement' AND (proof.source_data->>'date')::date<=$3
        AND (proof.source_ciphertext IS NOT NULL OR t.amount_ciphertext IS NOT NULL OR (proof.source_data->>'date')::date<>t.transaction_date
          OR (proof.source_data->>'amount')::bigint<>t.amount_minor)`,
      [this.db.userId, accountId, date],
    );
    for (const row of rows) {
      const source = await readSourceEvidence(this.db, row);
      if (
        source.date !== isoDate(row.transaction_date) ||
        source.amount !==
          Number(await readTransactionAmount(this.db, { ...row, id: row.transaction_id }))
      )
        return true;
    }
    return false;
  }
  async unobservedCount(accountId: string, date: string) {
    const [row] = await this.db.query(
      'SELECT count(*)::int AS count FROM wallet.transactions WHERE user_id=$1 AND account_id=$2 AND reversed_at IS NULL AND transaction_date=$3 AND NOT balance_basis_included',
      [this.db.userId, accountId, date],
    );
    return row.count as number;
  }
  async confirmed(importId: string) {
    const [row] = await this.db.query(
      "SELECT id FROM wallet.import_batches WHERE user_id=$1 AND id=$2 AND status='confirmed'",
      [this.db.userId, importId],
    );
    return !!row;
  }
  async event(accountId: string, id: string) {
    const [row] = await this.db.query(
      'SELECT * FROM wallet.account_balance_history WHERE user_id=$1 AND account_id=$2 AND id=$3',
      [this.db.userId, accountId, id],
    );
    return row ? this.historyResource(row) : null;
  }
  async knownIncludedIds(accountId: string, date: string) {
    const rows = await this.db.query(
      'SELECT id FROM wallet.transactions WHERE user_id=$1 AND account_id=$2 AND transaction_date=$3 AND reversed_at IS NULL AND balance_basis_included',
      [this.db.userId, accountId, date],
    );
    return rows.map((row) => row.id as string);
  }
  async knownDateIds(accountId: string, date: string) {
    const rows = await this.db.query(
      'SELECT id FROM wallet.transactions WHERE user_id=$1 AND account_id=$2 AND transaction_date=$3 AND reversed_at IS NULL',
      [this.db.userId, accountId, date],
    );
    return rows.map((row) => row.id as string);
  }
  async restoreMarkers(accountId: string, ids: string[]) {
    await this.db.query(
      'UPDATE wallet.transactions SET balance_basis_included=(id=ANY($3::uuid[])) WHERE user_id=$1 AND account_id=$2',
      [this.db.userId, accountId, ids],
    );
  }
  async setMarkers(accountId: string, value: boolean) {
    await this.db.query(
      'UPDATE wallet.transactions SET balance_basis_included=$3 WHERE user_id=$1 AND account_id=$2',
      [this.db.userId, accountId, value],
    );
  }
}
