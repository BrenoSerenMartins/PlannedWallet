import { sumTransactionAmounts } from '../../../core/database/transaction-amount.js';
import {
  readAccountDailyTotals,
  readDailyTotals,
} from '../../../core/database/account-daily-totals.js';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  FinancialCryptoService,
  type FinancialEnvelope,
} from '../../../core/crypto/financial-crypto.js';
import { DatabaseService } from '../../../core/database/index.js';
import { isoDate } from '../../../core/rest/index.js';
import type {
  AccountResource,
  BalanceBasis,
  BalanceHistory,
} from '../../../core/integration/index.js';
import type { CreateAccountDto } from '../dto/create-account.dto.js';
@Injectable()
export class AccountsRepository {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Optional() @Inject(FinancialCryptoService) private readonly crypto?: FinancialCryptoService,
  ) {}
  async readOpening(
    id: string,
    plain: string | number | null,
    encrypted: FinancialEnvelope | null,
  ) {
    if (!encrypted) return Number(plain);
    if (!this.crypto) throw new Error('Financial crypto is required to read this balance.');
    return this.crypto.decrypt<number>(this.db.workspaceId, 'account-opening', id, encrypted);
  }
  async readHistoryBases(id: string, ciphertext: FinancialEnvelope) {
    if (!this.crypto) throw new Error('Financial crypto is required to read the balance history.');
    return this.crypto.decrypt<
      Pick<BalanceHistory, 'previousBase' | 'newBase'> &
        Partial<Pick<BalanceHistory, 'previousBasis' | 'newBasis' | 'reason' | 'details'>>
    >(this.db.workspaceId, 'account-balance-history', id, ciphertext);
  }

  async sealHistory(event: BalanceHistory) {
    if (!this.crypto) throw new Error('Financial crypto is required to write the balance history.');
    const { previousBase, newBase, previousBasis, newBasis, reason, details } = event;
    return this.crypto.encrypt(this.db.workspaceId, 'account-balance-history', event.id, {
      previousBase,
      newBase,
      previousBasis,
      newBasis,
      reason,
      details,
    });
  }

  async sealOpening(id: string, amount: number) {
    if (!this.crypto) throw new Error('Financial crypto is required to write this balance.');
    return this.crypto.encrypt(this.db.workspaceId, 'account-opening', id, amount);
  }

  async readBasis(
    id: string,
    stored: BalanceBasis & { referenceBalanceCiphertext?: FinancialEnvelope },
  ): Promise<BalanceBasis> {
    const { referenceBalanceCiphertext, ...basis } = stored;
    if (!referenceBalanceCiphertext) return basis;
    if (!this.crypto)
      throw new Error('Financial crypto is required to read the balance reference.');
    const referenceBalance = await this.crypto.decrypt<number>(
      this.db.workspaceId,
      'account-balance-reference',
      id,
      referenceBalanceCiphertext,
    );
    return { ...basis, referenceBalance };
  }

  async sealBasis(id: string, basis: BalanceBasis) {
    if (basis.kind !== 'manual' && basis.kind !== 'statement') return basis;
    if (!this.crypto)
      throw new Error('Financial crypto is required to write the balance reference.');
    const { referenceBalance, ...metadata } = basis;
    if (referenceBalance == null) throw new Error('Missing balance reference amount.');
    const referenceBalanceCiphertext = await this.crypto.encrypt(
      this.db.workspaceId,
      'account-balance-reference',
      id,
      referenceBalance,
    );
    return { ...metadata, referenceBalanceCiphertext };
  }

  async migrateOpeningBalances(encrypted: boolean) {
    const rows = await this.db.query(
      `SELECT id,opening_balance_minor,opening_balance_ciphertext,balance_basis FROM wallet.financial_accounts
       WHERE workspace_id=wallet.current_workspace_id()
         AND ((opening_balance_ciphertext IS NOT NULL)<>$1
           OR ($1 AND balance_basis->>'kind' IN ('manual','statement')
               AND NOT (balance_basis ? 'referenceBalanceCiphertext')))
       ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
      [encrypted],
    );
    for (const row of rows) {
      const amount = await this.readOpening(
        row.id,
        row.opening_balance_minor,
        row.opening_balance_ciphertext,
      );
      const ciphertext = encrypted ? await this.sealOpening(row.id, amount) : null;
      const basis = await this.readBasis(row.id, row.balance_basis);
      const storedBasis = encrypted ? await this.sealBasis(row.id, basis) : basis;
      await this.db.query(
        'UPDATE wallet.financial_accounts SET opening_balance_minor=$2,opening_balance_ciphertext=$3,balance_basis=$4 WHERE id=$1',
        [row.id, encrypted ? null : amount, ciphertext, storedBasis],
      );
    }
    return rows.length;
  }

  async list(): Promise<AccountResource[]> {
    const rows = await this.db.query(
      `SELECT a.*,
        NOT EXISTS(SELECT 1 FROM wallet.transactions existing WHERE existing.user_id=a.user_id AND existing.account_id=a.id)
        AND NOT EXISTS(SELECT 1 FROM wallet.account_balance_history h WHERE h.user_id=a.user_id AND h.account_id=a.id) AS opening_position_editable
      FROM wallet.financial_accounts a
      WHERE a.user_id=$1 ORDER BY a.created_at,a.id`,
      [this.db.userId],
    );
    const totals = await readAccountDailyTotals(
      this.db,
      rows.map((row) => row.id),
    );
    return Promise.all(
      rows.map(async (r) => {
        const openingBalance = await this.readOpening(
          r.id,
          r.opening_balance_minor,
          r.opening_balance_ciphertext,
        );
        return {
          defaultIncomeCategoryId: r.default_income_category_id ?? null,
          defaultExpenseCategoryId: r.default_expense_category_id ?? null,
          balanceBasis: await this.readBasis(r.id, r.balance_basis),
          benefitCreditMonth: r.benefit_credit_month ?? 'received',
          parentAccountId: r.parent_account_id ?? null,
          pocketAliases: r.pocket_aliases ?? [],
          id: r.id,
          name: r.name,
          institution: r.institution,
          type: r.type,
          currency: r.currency,
          openingBalance,
          canEditOpeningPosition: r.opening_position_editable,
          openingDate: isoDate(r.opening_date),
          balance: Number(BigInt(openingBalance) + (totals.get(r.id) ?? 0n)),
          version: r.version,
          archived: !!r.archived_at,
        };
      }),
    );
  }
  async positions(
    dates: string[],
  ): Promise<import('../../../core/integration/index.js').HistoricalPosition[]> {
    // Walk only the active reference lineage. An undone/replaced observation must
    // not become an anchor merely because it exists in the append-only audit.
    const rows = await this.db.query(
      `WITH RECURSIVE anchors AS (
        SELECT a.id,a.user_id,a.workspace_id,a.opening_date,a.balance_basis AS basis,
          a.opening_balance_minor AS base,a.opening_balance_ciphertext AS ciphertext,NULL::uuid AS history_id,0 AS depth,ARRAY[]::uuid[] AS visited
        FROM wallet.financial_accounts a WHERE a.user_id=$1
        UNION ALL
        SELECT x.id,x.user_id,x.workspace_id,x.opening_date,h.previous_basis,h.previous_base_minor,h.bases_ciphertext,h.id,x.depth+1,x.visited||h.id
        FROM anchors x JOIN wallet.account_balance_history h ON h.id::text=x.basis->>'originId'
          AND h.account_id=x.id AND h.user_id=x.user_id AND h.workspace_id=x.workspace_id
        WHERE NOT h.id=ANY(x.visited) AND x.depth<100
      ), cuts AS (
        SELECT a.id,a.user_id,a.workspace_id,cut.date,chosen.basis,chosen.base,chosen.ciphertext,chosen.history_id,chosen.reference
        FROM wallet.financial_accounts a CROSS JOIN unnest($2::date[]) AS cut(date)
        LEFT JOIN LATERAL (
          SELECT x.basis,x.base,x.ciphertext,x.history_id,coalesce(x.basis->>'referenceDate',CASE WHEN x.basis->>'kind'='legacy' THEN x.opening_date::text END) AS reference
          FROM anchors x WHERE x.id=a.id
            AND (coalesce(x.basis->>'referenceDate',CASE WHEN x.basis->>'kind'='legacy' THEN x.opening_date::text END)<cut.date::text
              OR (x.basis->>'kind'='legacy' AND x.opening_date<=cut.date)
              OR (x.basis->>'kind'='statement' AND coalesce(x.basis->>'referencePoint','')<>'closing' AND x.basis->>'referenceDate'=cut.date::text))
          ORDER BY x.depth LIMIT 1
        ) chosen ON true WHERE a.user_id=$1
      )
      SELECT c.id,c.date,c.basis,c.reference,c.base,c.ciphertext,c.history_id,
        coalesce(jsonb_agg(jsonb_build_object('id',t.id,'amount_minor',t.amount_minor::text,'amount_ciphertext',t.amount_ciphertext))
          FILTER (WHERE t.id IS NOT NULL),'[]'::jsonb) AS same_day_movements
      FROM cuts c
      LEFT JOIN wallet.account_balance_history anchor ON anchor.id::text=c.basis->>'originId'
        AND anchor.account_id=c.id AND anchor.user_id=c.user_id AND anchor.workspace_id=c.workspace_id
      LEFT JOIN wallet.transactions t ON t.account_id=c.id AND t.user_id=c.user_id AND t.workspace_id=c.workspace_id
        AND t.reversed_at IS NULL AND t.transaction_date=c.reference::date AND t.transaction_date<c.date
        AND c.basis->>'kind'<>'legacy'
        AND NOT (c.basis->>'kind'='statement' AND coalesce(c.basis->>'referencePoint','')<>'closing')
        AND NOT CASE WHEN anchor.details ? 'knownSameDayIds' THEN (anchor.details->'knownSameDayIds') ? t.id::text ELSE t.balance_basis_included END
      GROUP BY c.id,c.date,c.basis,c.reference,c.base,c.ciphertext,c.history_id`,
      [this.db.userId, dates],
    );
    const dailyTotals = rows.length
      ? await readDailyTotals(this.db, null, [...dates].sort().at(-1)!)
      : [];
    const dailyByAccount = new Map<string, Map<string, bigint>>();
    for (const { accountId, day, amount } of dailyTotals) {
      const daily = dailyByAccount.get(accountId) ?? new Map<string, bigint>();
      daily.set(day, (daily.get(day) ?? 0n) + amount);
      dailyByAccount.set(accountId, daily);
    }
    return Promise.all(
      rows.map(async (row) => {
        const history =
          row.history_id && row.ciphertext
            ? await this.readHistoryBases(row.history_id, row.ciphertext)
            : null;
        const basis =
          history?.previousBasis ?? (row.basis && (await this.readBasis(row.id, row.basis)));
        const base =
          basis?.kind === 'legacy'
            ? row.history_id
              ? (history?.previousBase ?? row.base)
              : await this.readOpening(row.id, row.base, row.ciphertext)
            : basis?.referenceBalance;
        const known =
          row.basis && !row.basis.reviewRequired && row.basis.kind !== 'unknown' && base != null;
        const date = isoDate(row.date);
        let balance = null;
        if (known) {
          let net = await sumTransactionAmounts(this.db, row.same_day_movements);
          const includesReference =
            row.basis.kind === 'legacy' ||
            (row.basis.kind === 'statement' && row.basis.referencePoint !== 'closing');
          for (const [day, amount] of dailyByAccount.get(row.id) ?? [])
            if (
              row.reference &&
              day < date &&
              (day > row.reference || (day === row.reference && includesReference))
            )
              net += amount;
          balance = Number(BigInt(base) + net);
        }
        return {
          accountId: row.id,
          date,
          balance,
          referenceDate: row.reference ?? null,
          reason: known
            ? null
            : row.basis?.reviewRequired
              ? 'reference-under-review'
              : 'missing-reference',
        };
      }),
    );
  }
  async lock(id: string) {
    await this.db.query(
      'SELECT id FROM wallet.financial_accounts WHERE user_id=$1 AND id=$2 FOR UPDATE',
      [this.db.userId, id],
    );
  }
  async rememberPocketAlias(id: string, alias: string) {
    await this.db.query(
      `UPDATE wallet.financial_accounts SET pocket_aliases=array_append(pocket_aliases,$2)
       WHERE id=$1 AND parent_account_id IS NOT NULL AND cardinality(pocket_aliases)<250 AND NOT ($2=ANY(pocket_aliases))`,
      [id, alias],
    );
  }

  async create(
    input: CreateAccountDto & { parentAccountId?: string | null; pocketAliases?: string[] },
  ) {
    const id = randomUUID();
    await this.db.query(
      'INSERT INTO wallet.financial_accounts(id,user_id,name,institution,type,opening_balance_minor,opening_date,balance_basis,benefit_credit_month,parent_account_id,pocket_aliases) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [
        id,
        this.db.userId,
        input.name.trim(),
        input.institution.trim(),
        input.type,
        input.openingBalance,
        input.openingDate,
        JSON.stringify({ kind: input.openingBalance ? 'legacy' : 'unknown' }),
        input.benefitCreditMonth ?? 'received',
        input.parentAccountId ?? null,
        input.pocketAliases ?? [],
      ],
    );
    return id;
  }
  async update(id: string, input: CreateAccountDto) {
    const [row] = await this.db.query(
      'SELECT opening_balance_minor,opening_balance_ciphertext FROM wallet.financial_accounts WHERE user_id=$1 AND id=$2 FOR UPDATE',
      [this.db.userId, id],
    );
    if (!row) return;
    const previous = await this.readOpening(
      id,
      row.opening_balance_minor,
      row.opening_balance_ciphertext,
    );
    const openingBalance = input.openingBalance ?? previous;
    const ciphertext = row.opening_balance_ciphertext
      ? await this.sealOpening(id, openingBalance)
      : null;
    await this.db.query(
      `UPDATE wallet.financial_accounts SET name=$3,institution=$4,type=$5,opening_balance_minor=CASE WHEN $9::jsonb IS NULL THEN $6::bigint END,opening_balance_ciphertext=$9,opening_date=$7,balance_basis=CASE WHEN $10::boolean OR opening_date IS DISTINCT FROM $7 THEN jsonb_build_object('kind',CASE WHEN $11::boolean THEN 'unknown' ELSE 'legacy' END) ELSE balance_basis END,benefit_credit_month=$8,version=version+1 WHERE user_id=$1 AND id=$2`,
      [
        this.db.userId,
        id,
        input.name.trim(),
        input.institution.trim(),
        input.type,
        ciphertext ? null : openingBalance,
        input.openingDate,
        input.benefitCreditMonth ?? 'received',
        ciphertext,
        previous !== openingBalance,
        openingBalance === 0,
      ],
    );
  }
  async defaultCategory(id: string, type: string) {
    return (
      (
        await this.db.query(
          'SELECT id FROM wallet.categories WHERE user_id=$1 AND id=$2 AND type=$3 AND archived_at IS NULL',
          [this.db.userId, id, type],
        )
      ).length > 0
    );
  }
  async setDefaults(id: string, income: string | null, expense: string | null) {
    await this.db.query(
      'UPDATE wallet.financial_accounts SET default_income_category_id=$3,default_expense_category_id=$4 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id, income, expense],
    );
  }
  async setBenefitMonth(id: string, month: 'received' | 'following') {
    await this.db.query(
      'UPDATE wallet.financial_accounts SET benefit_credit_month=$3,version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id, month],
    );
  }
  async hasTransactions(id: string) {
    return (
      (
        await this.db.query(
          'SELECT id FROM wallet.transactions WHERE user_id=$1 AND account_id=$2 UNION ALL SELECT id FROM wallet.account_balance_history WHERE user_id=$1 AND account_id=$2 LIMIT 1',
          [this.db.userId, id],
        )
      ).length > 0
    );
  }
}
