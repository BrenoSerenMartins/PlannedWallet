export type TransactionActionType =
  | 'transaction_created'
  | 'transaction_updated'
  | 'transaction_classified'
  | 'transaction_storage_migrated'
  | 'transaction_reversed'
  | 'transfer_recorded'
  | 'transfer_reversed'
  | 'refund_recorded'
  | 'chargeback_recorded'
  | 'statement_import_confirmed'
  | 'statement_import_reversed'
  | 'card_invoice_import_confirmed';

export interface TransactionActionState {
  accountId: string;
  categoryId: string | null;
  transactionDate: string;
  transactionType: string;
  amountMinor: string;
  updatedAt: string;
  reversedAt: string | null;
  refundOfId: string | null;
  transferGroupId: string | null;
  version: number;
}

export interface TransactionActionEvent {
  actionId: string;
  type: TransactionActionType;
  workspaceId: string;
  changes: {
    transactionId: string;
    before: TransactionActionState | null;
    after: TransactionActionState | null;
  }[];
}

export type TransactionActionHandler = (event: TransactionActionEvent) => void | Promise<void>;

export type StoredTransactionActionState = Omit<TransactionActionState, 'amountMinor'> & {
  amountMinor: string | null;
  amountCiphertext?: object | null;
};

export type StoredTransactionActionChange = {
  transactionId: string;
  before: StoredTransactionActionState | null;
  after: StoredTransactionActionState | null;
};
