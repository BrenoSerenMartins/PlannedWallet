import { isoDate } from '../../../core/rest/index.js';
export function transactionResource(row: Record<string, any>) {
  return {
    categoryOrigin: !row.category_id
      ? null
      : row.category_choice_explicit
        ? 'manual'
        : row.classification_rule_id
          ? 'rule'
          : (row.category_origin ?? null),
    statementLocked: !!row.statement_lock_id,
    categoryChoiceExplicit: !!row.category_choice_explicit,
    cardPayment: row.card_payment ?? null,
    managedKind: row.managed_kind ?? null,
    counterpartyId: row.counterparty_id ?? null,
    classificationRuleId: row.classification_rule_id ?? null,
    sourceKind: row.source_kind ?? 'manual',
    reconciliationStatus: row.reconciled ? ('reconciled' as const) : ('pending' as const),
    balanceAdjustment: row.balance_adjustment ?? null,
    refundOfId: row.refund_of_id ?? null,
    id: row.id,
    accountId: row.account_id,
    categoryId: row.category_id,
    transactionDate: isoDate(row.transaction_date),
    ...(row.reporting_date ? { reportingDate: isoDate(row.reporting_date) } : {}),
    description: row.description,
    amount: Number(row.amount_minor),
    transactionType: row.transaction_type,
    sourceOperationId: row.source_operation_id,
    importBatchId: row.import_batch_id,
    transferGroupId: row.transfer_group_id,
    brand: row.brand,
    installments: row.installments,
    installmentNumber: row.installment_number,
    merchant: row.merchant,
    counterparty: row.counterparty,
    version: row.version,
  };
}
