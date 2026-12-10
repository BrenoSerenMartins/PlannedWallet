import { readTransactionAmount } from './transaction-amount.js';
import type { DatabaseService } from './index.js';

type DailyTotal = {
  accountId: string;
  categoryId: string | null;
  day: string;
  nextMonth: string;
  type: string;
  amount: bigint;
  inflow: bigint;
  outflow: bigint;
  count: bigint;
};

async function* pendingProtectedAmounts(
  db: DatabaseService,
  accountIds: string[] | null,
  before: string | null,
  from: string | null = null,
) {
  const earliest = from && new Date(from + 'T00:00:00Z');
  if (earliest) {
    const day = earliest.getUTCDate();
    earliest.setUTCDate(1);
    earliest.setUTCMonth(earliest.getUTCMonth() - 1);
    const last = new Date(Date.UTC(earliest.getUTCFullYear(), earliest.getUTCMonth() + 1, 0));
    earliest.setUTCDate(Math.min(day, last.getUTCDate()));
  }
  for (const change of await db.pendingProtectedTransactionChanges()) {
    for (const [state, direction] of [
      [change.before, -1n],
      [change.after, 1n],
    ] as const) {
      if (
        !state?.amountCiphertext ||
        state.reversedAt ||
        (accountIds && !accountIds.includes(state.accountId)) ||
        (before && state.transactionDate >= before) ||
        (earliest && state.transactionDate < earliest.toISOString().slice(0, 10))
      )
        continue;
      const amount = await readTransactionAmount(db, {
        id: change.transactionId,
        amount_minor: state.amountMinor,
        amount_ciphertext: state.amountCiphertext,
      });
      yield { state, direction, amount };
    }
  }
}

export async function readDailyTotals(
  db: DatabaseService,
  accountIds: string[] | null = null,
  before: string | null = null,
  from: string | null = null,
): Promise<DailyTotal[]> {
  if (accountIds?.length === 0) return [];
  const rows = await db.queryProtected(
    { entity: 'ledger-daily-total', operation: 'read' },
    `SELECT jsonb_build_array(d.transaction_date::text,d.account_id::text,d.transaction_type,
              d.category_id::text) AS id,
            CASE WHEN d.amounts_ciphertext IS NULL THEN jsonb_build_array('0','0','0') END AS payload,
            d.amounts_ciphertext AS payload_ciphertext,
            d.amount_minor::text AS amount_delta,d.inflow_minor::text AS inflow_delta,
            d.outflow_minor::text AS outflow_delta,d.entry_count::text AS count,
            (date_trunc('month',d.transaction_date)+interval '1 month')::date::text AS next_month
     FROM wallet.ledger_daily_total_entries d
     WHERE d.user_id=$1 AND d.workspace_id=wallet.current_workspace_id()
       AND ($2::uuid[] IS NULL OR d.account_id=ANY($2))
       AND ($3::date IS NULL OR d.transaction_date<$3)
       AND ($4::date IS NULL OR d.transaction_date >= ($4::date - interval '1 month'))`,
    [db.userId, accountIds, before, from],
  );
  const totals = new Map<string, DailyTotal>();
  for (const row of rows) {
    const [day, accountId, type, categoryId] = row.id as [string, string, string, string | null];
    const key = JSON.stringify(row.id);
    const current = totals.get(key) ?? {
      day,
      accountId,
      type,
      categoryId,
      nextMonth: String(row.next_month),
      amount: 0n,
      inflow: 0n,
      outflow: 0n,
      count: 0n,
    };
    const [amount, inflow, outflow] = row.payload as [string, string, string];
    current.amount += BigInt(amount) + BigInt(row.amount_delta);
    current.inflow += BigInt(inflow) + BigInt(row.inflow_delta);
    current.outflow += BigInt(outflow) + BigInt(row.outflow_delta);
    current.count += BigInt(row.count);
    totals.set(key, current);
  }
  for await (const { state, direction, amount } of pendingProtectedAmounts(
    db,
    accountIds,
    before,
    from,
  )) {
    const { accountId, categoryId, transactionDate: day, transactionType: type } = state;
    const key = JSON.stringify([day, accountId, type, categoryId]);
    const nextMonth = new Date(day.slice(0, 7) + '-01T00:00:00Z');
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const current = totals.get(key) ?? {
      accountId,
      categoryId,
      day,
      type,
      nextMonth: nextMonth.toISOString().slice(0, 10),
      amount: 0n,
      inflow: 0n,
      outflow: 0n,
      count: 0n,
    };
    current.amount += amount * direction;
    current.inflow += amount > 0n ? amount * direction : 0n;
    current.outflow += amount < 0n ? -amount * direction : 0n;
    current.count += direction;
    totals.set(key, current);
  }
  return [...totals.values()].filter((row) => row.count > 0n);
}

export async function readAccountDailyTotals(
  db: DatabaseService,
  accountIds: string[] | null = null,
  before: string | null = null,
): Promise<Map<string, bigint>> {
  if (accountIds?.length === 0) return new Map();
  const rows = await db.queryProtected(
    { entity: 'ledger-daily-total', operation: 'read' },
    `WITH entries AS NOT MATERIALIZED (
       SELECT * FROM wallet.ledger_daily_total_entries
       WHERE user_id=$1 AND workspace_id=wallet.current_workspace_id()
         AND ($2::uuid[] IS NULL OR account_id=ANY($2))
         AND ($3::date IS NULL OR transaction_date<$3)
     )
     SELECT account_id,to_jsonb(account_id::text) AS id,
            jsonb_build_array(sum(amount_minor)::text) AS payload,NULL::jsonb AS payload_ciphertext
     FROM entries GROUP BY account_id
     UNION ALL
     SELECT account_id,jsonb_build_array(transaction_date::text,account_id::text,transaction_type,category_id::text),
            NULL::jsonb,amounts_ciphertext
     FROM entries WHERE amounts_ciphertext IS NOT NULL`,
    [db.userId, accountIds, before],
  );
  const totals = new Map<string, bigint>();
  for (const row of rows) {
    totals.set(row.account_id, (totals.get(row.account_id) ?? 0n) + BigInt(row.payload[0]));
  }
  for await (const { state, direction, amount } of pendingProtectedAmounts(db, accountIds, before))
    totals.set(state.accountId, (totals.get(state.accountId) ?? 0n) + amount * direction);
  return totals;
}
