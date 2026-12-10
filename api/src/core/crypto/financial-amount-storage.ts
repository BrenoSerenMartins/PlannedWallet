export const financialAmountColumns = {
  investment_holdings: ['capital_minor', 'market_minor'],
  investment_events: ['amount_minor', 'capital_removed_minor'],
  wealth_items: ['value_minor'],
  savings_goals: ['target_minor'],
  goal_allocations: ['delta_minor'],
  import_batches: ['opening_balance_minor', 'closing_balance_minor'],
  credit_cards: ['limit_minor'],
  card_purchases: ['amount_minor'],
  card_bill_entries: ['amount_minor'],
  card_payments: ['amount_minor'],
  card_recurring_rules: ['amount_minor'],
} as const;
export type FinancialAmountTable = keyof typeof financialAmountColumns;
