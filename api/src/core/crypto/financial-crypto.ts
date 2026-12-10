import { transactionAmountEntity } from '../database/transaction-amount.js';
import { transactionDescriptionEntity } from '../database/transaction-description.js';
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { Inject, Injectable, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import { DatabaseService } from '../database/index.js';
import { Configuration } from '../config/index.js';

import { financialAmountColumns, type FinancialAmountTable } from './financial-amount-storage.js';

import {
  sourceEvidenceMetadata,
  sourceEvidenceRecordId,
} from '../database/source-evidence-storage.js';
import type { SourceEvidence } from '../integration/source-evidence.js';

export type FinancialEnvelope = {
  v: 1 | 2;
  keyVersion: number;
  iv: string;
  tag: string;
  data: string;
};
type WrappedKey = { master?: 'app'; iv: string; tag: string; data: string };

function seal(key: Buffer, plaintext: Buffer, aad: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}
function open(key: Buffer, value: WrappedKey, aad: string) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]);
}

const financialCopies: readonly {
  table: string;
  column: string;
  entity: string;
  key?: 'month';
  numeric?: true;
  rawText?: true;
  cipherColumn?: string;
  nullable?: true;
  compoundKey?: true;
}[] = [
  { table: 'command_receipts', column: 'result', entity: 'command-receipt' },
  { table: 'restore_batches', column: 'payload', entity: 'restore-preview' },
  { table: 'recognition_previews', column: 'payload', entity: 'recognition-preview' },
  { table: 'recognition_changes', column: 'before_data', entity: 'recognition-change' },
  { table: 'wealth_history', column: 'data', entity: 'wealth-history' },
  { table: 'investment_events', column: 'before_state', entity: 'investment-before-state' },
  { table: 'investment_events', column: 'details', entity: 'investment-details' },
  {
    table: 'commitment_schedules',
    column: 'amount_minor',
    entity: 'commitment-amount',
    numeric: true,
  },
  { table: 'commitment_occurrences', column: 'snapshot', entity: 'commitment-snapshot' },
  {
    table: 'planning_opening_overrides',
    column: 'amount_minor',
    entity: 'planning-opening',
    key: 'month',
    numeric: true,
  },
  {
    table: 'monthly_plans',
    column: 'contribution_minor',
    entity: 'plan-contribution',
    cipherColumn: 'contribution_ciphertext',
    numeric: true,
    nullable: true,
  },
  {
    table: 'monthly_plan_lines',
    column: 'amount_minor',
    entity: 'plan-line',
    numeric: true,
    compoundKey: true,
  },
  {
    table: 'card_purchases',
    column: 'description',
    entity: 'card-purchase-description',
    rawText: true,
  },
  {
    table: 'card_bill_entries',
    column: 'description',
    entity: 'card-bill-entry-description',
    rawText: true,
  },
  { table: 'monthly_plans', column: 'card_plans', entity: 'monthly-plan-cards' },
  {
    table: 'transactions',
    column: 'amount_minor',
    entity: transactionAmountEntity,
    numeric: true,
    nullable: true,
  },
  {
    table: 'transactions',
    column: 'description',
    entity: transactionDescriptionEntity,
    rawText: true,
    nullable: true,
  },
] as const;

@Injectable()
export class FinancialCryptoService implements OnModuleInit {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(Configuration) private readonly config: Configuration,
  ) {}

  onModuleInit() {
    this.db.registerProtectedPayloadCodec({
      encode: async (entity, recordId, value) => {
        const stored = await this.encodeForStorage({ entity, recordId, value, encrypted: true });
        return stored.ciphertext!;
      },
      decode: (entity, recordId, ciphertext) =>
        this.decrypt(this.db.workspaceId, entity, recordId, ciphertext as FinancialEnvelope),
    });
    this.db.beforeWorkspaceWriteCommit(() => this.resealDailyTotals());
  }

  private async resealDailyTotals() {
    const rows = await this.db.query<{
      id: string;
      day: string;
      account_id: string;
      transaction_type: string;
      category_id: string | null;
      amount: string;
      inflow: string;
      outflow: string;
      entry_count: string;
      previous_ciphertext: FinancialEnvelope | null;
    }>(
      `SELECT q.id,q.transaction_date::text AS day,q.account_id,q.transaction_type,q.category_id,
              d.amount_minor::text AS amount,d.inflow_minor::text AS inflow,d.outflow_minor::text AS outflow,d.entry_count::text,q.previous_ciphertext
       FROM wallet.daily_total_reseal_queue q
       JOIN wallet.ledger_daily_totals d ON d.user_id=q.user_id AND d.workspace_id=q.workspace_id
         AND d.transaction_date=q.transaction_date AND d.account_id=q.account_id
         AND d.transaction_type=q.transaction_type AND d.category_id IS NOT DISTINCT FROM q.category_id
       WHERE q.workspace_id=wallet.current_workspace_id()`,
    );
    for (const row of rows) {
      const key = [row.day, row.account_id, row.transaction_type, row.category_id];
      const match = `workspace_id=wallet.current_workspace_id() AND transaction_date=$1
             AND account_id=$2 AND transaction_type=$3 AND category_id IS NOT DISTINCT FROM $4`;
      if (row.entry_count === '0') {
        await this.db.query(`DELETE FROM wallet.ledger_daily_totals WHERE ${match}`, key);
      } else {
        const recordId = JSON.stringify(key);
        const entity = 'ledger-daily-total';
        const previous = await this.decodeFromStorage({
          entity,
          recordId,
          plain: ['0', '0', '0'],
          ciphertext: row.previous_ciphertext,
        });
        const value = [row.amount, row.inflow, row.outflow].map((delta, index) =>
          (BigInt(previous[index]) + BigInt(delta)).toString(),
        );
        const { ciphertext } = await this.encodeForStorage({
          entity,
          recordId,
          value,
          encrypted: true,
        });
        await this.db.query(
          `UPDATE wallet.ledger_daily_totals SET amount_minor=NULL,inflow_minor=NULL,
                  outflow_minor=NULL,amounts_ciphertext=$5 WHERE ${match}`,
          [...key, ciphertext],
        );
      }
      await this.db.query('DELETE FROM wallet.daily_total_reseal_queue WHERE id=$1', [row.id]);
    }
  }

  private kek() {
    const encoded = this.config.financialDataKek;
    const key = encoded ? Buffer.from(encoded, 'base64') : Buffer.alloc(0);
    if (key.length !== 32) {
      throw new ServiceUnavailableException(
        'A criptografia financeira não está configurada. Defina FINANCIAL_DATA_KEK_BASE64 com uma chave aleatória de 32 bytes em Base64.',
      );
    }
    return key;
  }

  private unwrap(value: WrappedKey, owner: string, version: number) {
    const appKey = value.master === 'app';
    return open(
      appKey ? this.appKey() : this.kek(),
      value,
      `plannedwallet:dek:${owner}:${version}${appKey ? ':app' : ''}`,
    );
  }

  private async dek() {
    const owner = this.db.userId;
    const existing = await this.db.query<{ key_version: number; wrapped_key: WrappedKey }>(
      'SELECT key_version,wrapped_key FROM wallet.financial_data_keys WHERE user_id=$1 AND retired_at IS NULL ORDER BY key_version DESC LIMIT 1',
      [owner],
    );
    if (existing[0]) {
      const row = existing[0];
      return {
        key: this.unwrap(row.wrapped_key, owner, row.key_version),
        version: row.key_version,
      };
    }
    const raw = randomBytes(32);
    const version = 1;
    const wrapped = this.config.appDataKey
      ? { master: 'app', ...seal(this.appKey(), raw, `plannedwallet:dek:${owner}:${version}:app`) }
      : seal(this.kek(), raw, `plannedwallet:dek:${owner}:${version}`);
    await this.db.query(
      'INSERT INTO wallet.financial_data_keys(user_id,key_version,wrapped_key) VALUES($1,$2,$3::jsonb) ON CONFLICT(user_id,key_version) DO NOTHING',
      [owner, version, JSON.stringify(wrapped)],
    );
    const winner = await this.db.query<{ key_version: number; wrapped_key: WrappedKey }>(
      'SELECT key_version,wrapped_key FROM wallet.financial_data_keys WHERE user_id=$1 AND retired_at IS NULL ORDER BY key_version DESC LIMIT 1',
      [owner],
    );
    if (!winner[0]) throw new Error('Financial data key could not be initialized.');
    return {
      key: this.unwrap(winner[0].wrapped_key, owner, winner[0].key_version),
      version: winner[0].key_version,
    };
  }

  private appKey() {
    const key = Buffer.from(this.config.appDataKey ?? '', 'base64');
    if (key.length !== 32)
      throw new ServiceUnavailableException(
        'Configure APP_DATA_KEY_BASE64 com 32 bytes aleatórios em Base64.',
      );
    return key;
  }

  requireMigrationKey() {
    this.appKey();
  }

  private workspaceKey(workspaceId: string) {
    const key = this.appKey();
    const scope = JSON.stringify([this.db.userId, workspaceId]);
    return Buffer.from(
      hkdfSync('sha256', key, Buffer.from(scope), 'plannedwallet:workspace-data:v2', 32),
    );
  }

  async encrypt<T>(
    workspaceId: string,
    entity: string,
    recordId: string,
    value: T,
  ): Promise<FinancialEnvelope> {
    const plaintext = Buffer.from(JSON.stringify(value));
    const scope = `${this.db.userId}:${workspaceId}:${entity}:${recordId}`;
    if (this.config.appDataKey)
      return {
        v: 2,
        keyVersion: 1,
        ...seal(this.workspaceKey(workspaceId), plaintext, `plannedwallet:data:v2:${scope}`),
      };
    const { key, version } = await this.dek();
    return { v: 1, keyVersion: version, ...seal(key, plaintext, `plannedwallet:data:v1:${scope}`) };
  }

  async decrypt<T>(
    workspaceId: string,
    entity: string,
    recordId: string,
    envelope: FinancialEnvelope,
  ): Promise<T> {
    if ((envelope.v !== 1 && envelope.v !== 2) || !Number.isInteger(envelope.keyVersion))
      throw new Error('Unsupported encrypted payload.');
    const owner = this.db.userId;
    if (envelope.v === 2) {
      if (envelope.keyVersion !== 1) throw new Error('Unsupported application key version.');
      const aad = `plannedwallet:data:v2:${owner}:${workspaceId}:${entity}:${recordId}`;
      return JSON.parse(open(this.workspaceKey(workspaceId), envelope, aad).toString('utf8')) as T;
    }
    const rows = await this.db.query<{ wrapped_key: WrappedKey }>(
      'SELECT wrapped_key FROM wallet.financial_data_keys WHERE user_id=$1 AND key_version=$2',
      [owner, envelope.keyVersion],
    );
    if (!rows[0]) throw new Error('Financial data key is unavailable.');
    const dek = this.unwrap(rows[0].wrapped_key, owner, envelope.keyVersion);
    const aad = `plannedwallet:data:v${envelope.v}:${owner}:${workspaceId}:${entity}:${recordId}`;
    return JSON.parse(open(dek, envelope, aad).toString('utf8')) as T;
  }

  async encodeForStorage<T>({
    entity,
    recordId,
    value,
    encrypted,
  }: {
    entity: string;
    recordId: string;
    value: T;
    encrypted: boolean;
  }): Promise<{ plain: T; ciphertext: null } | { plain: null; ciphertext: FinancialEnvelope }> {
    if (!encrypted) return { plain: value, ciphertext: null };
    return {
      plain: null,
      ciphertext: await this.encrypt(this.db.workspaceId, entity, recordId, value),
    };
  }

  decodeFromStorage<T>({
    entity,
    recordId,
    plain,
    ciphertext,
  }: {
    entity: string;
    recordId: string;
    plain: T;
    ciphertext: FinancialEnvelope | null;
  }): T | Promise<T> {
    if (!ciphertext) return plain;
    return this.decrypt<T>(this.db.workspaceId, entity, recordId, ciphertext);
  }

  async migrateFinancialCopies(encrypted: boolean) {
    let converted = 0;
    for (const {
      table,
      column,
      entity,
      key = 'id',
      numeric,
      rawText,
      nullable,
      compoundKey,
      cipherColumn = numeric ? 'amount_ciphertext' : `${column}_ciphertext`,
    } of financialCopies) {
      const recordKey = compoundKey
        ? "plan_id::text || ':' || category_id::text"
        : key === 'month'
          ? 'left(month::text,7)'
          : 'id::text';
      const rows = await this.db.query<{
        id: string;
        record_id: string;
        value: unknown;
        ciphertext: FinancialEnvelope | null;
      }>(
        `SELECT ${key}::text AS id,${recordKey} AS record_id,${column} AS value,${cipherColumn} AS ciphertext
         FROM wallet.${table} WHERE workspace_id=wallet.current_workspace_id()
           AND (${cipherColumn} IS NOT NULL)<>$1 ${nullable ? `AND (${column} IS NOT NULL OR ${cipherColumn} IS NOT NULL)` : ''}
         ORDER BY ${key} LIMIT 50 FOR UPDATE SKIP LOCKED`,
        [encrypted],
      );
      const migrate = async () => {
        for (const row of rows) {
          const recordId = row.record_id;
          const value = await this.decodeFromStorage({
            entity,
            recordId,
            plain: row.value,
            ciphertext: row.ciphertext,
          });
          const stored = await this.encodeForStorage({ entity, recordId, value, encrypted });
          await this.db.query(
            `UPDATE wallet.${table} SET ${column}=$2,${cipherColumn}=$3
           WHERE workspace_id=wallet.current_workspace_id() AND ${key}=$1`,
            [
              row.id,
              stored.ciphertext
                ? null
                : numeric || rawText
                  ? stored.plain
                  : JSON.stringify(stored.plain),
              stored.ciphertext,
            ],
          );
        }
      };
      if (table === 'transactions' && numeric && rows.length)
        await this.db.runTransactionAction('transaction_storage_migrated', migrate);
      else await migrate();
      converted += rows.length;
    }
    return converted;
  }

  async migrateDailyTotals(encrypted: boolean) {
    const rows = await this.db.query<{
      day: string;
      account_id: string;
      transaction_type: string;
      category_id: string | null;
      amount_minor: string | null;
      inflow_minor: string | null;
      outflow_minor: string | null;
      amounts_ciphertext: FinancialEnvelope | null;
    }>(
      `SELECT transaction_date::text AS day,account_id,transaction_type,category_id,
              amount_minor::text,inflow_minor::text,outflow_minor::text,amounts_ciphertext
       FROM wallet.ledger_daily_totals d
       WHERE d.workspace_id=wallet.current_workspace_id()
         AND (d.amounts_ciphertext IS NOT NULL)<>$1
         AND NOT EXISTS (
           SELECT 1 FROM wallet.daily_total_reseal_queue q
           WHERE q.user_id=d.user_id AND q.workspace_id=d.workspace_id
             AND q.transaction_date=d.transaction_date AND q.account_id=d.account_id
             AND q.transaction_type=d.transaction_type AND q.category_id IS NOT DISTINCT FROM d.category_id
         )
       ORDER BY transaction_date,account_id,transaction_type,category_id
       LIMIT 50 FOR UPDATE SKIP LOCKED`,
      [encrypted],
    );
    for (const row of rows) {
      const scope = [row.day, row.account_id, row.transaction_type, row.category_id];
      const id = JSON.stringify(scope);
      const current = [row.amount_minor, row.inflow_minor, row.outflow_minor];
      const ciphertext = encrypted
        ? await this.encrypt(this.db.workspaceId, 'ledger-daily-total', id, current)
        : null;
      const plain = row.amounts_ciphertext
        ? await this.decrypt<[string, string, string]>(
            this.db.workspaceId,
            'ledger-daily-total',
            id,
            row.amounts_ciphertext,
          )
        : [null, null, null];
      await this.db.query(
        `UPDATE wallet.ledger_daily_totals
         SET amount_minor=$5,inflow_minor=$6,outflow_minor=$7,amounts_ciphertext=$8
         WHERE workspace_id=wallet.current_workspace_id() AND transaction_date=$1
           AND account_id=$2 AND transaction_type=$3 AND category_id IS NOT DISTINCT FROM $4`,
        [...scope, ...plain, ciphertext],
      );
    }
    return rows.length;
  }

  async migrateNumericAmounts(encrypted: boolean) {
    let converted = 0;
    for (const table of Object.keys(financialAmountColumns) as FinancialAmountTable[]) {
      const columns = financialAmountColumns[table];
      const rows = await this.db.query(
        `SELECT id,amounts_ciphertext,${columns.join(',')} FROM wallet.${table}
         WHERE workspace_id=wallet.current_workspace_id()
           AND (amounts_ciphertext IS NOT NULL)<>$1
           ${table === 'import_batches' ? "AND report_type='account_statement'" : ''}
         ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
        [encrypted],
      );
      for (const row of rows) {
        const value = await this.decodeFromStorage({
          entity: table,
          recordId: row.id,
          plain: columns.map((column) => Number(row[column])),
          ciphertext: row.amounts_ciphertext,
        });
        const stored = await this.encodeForStorage({
          entity: table,
          recordId: row.id,
          value,
          encrypted,
        });
        const assignments = columns.map((column, index) => `${column}=$${index + 3}`);
        await this.db.query(
          `UPDATE wallet.${table} SET amounts_ciphertext=$2,${assignments.join(',')} WHERE id=$1`,
          [row.id, stored.ciphertext, ...columns.map((_, index) => stored.plain?.[index] ?? null)],
        );
      }
      converted += rows.length;
    }
    return converted;
  }

  async migrateImportItems(encrypted: boolean) {
    const rows = await this.db.query<{
      id: string;
      amount_minor: string | null;
      description: string | null;
      balance_after_minor: string | null;
      report_metadata: object | null;
      financial_ciphertext: FinancialEnvelope | null;
    }>(
      `SELECT id,amount_minor::text,description,balance_after_minor::text,report_metadata,financial_ciphertext
       FROM wallet.import_items WHERE workspace_id=wallet.current_workspace_id()
         AND (financial_ciphertext IS NOT NULL)<>$1 ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
      [encrypted],
    );
    for (const { id, financial_ciphertext, ...plain } of rows) {
      const entity = 'import-item';
      const value = await this.decodeFromStorage({
        entity,
        recordId: id,
        plain,
        ciphertext: financial_ciphertext,
      });
      const stored = await this.encodeForStorage({ entity, recordId: id, value, encrypted });
      await this.db.query(
        `UPDATE wallet.import_items SET amount_minor=$2,description=$3,balance_after_minor=$4,
         report_metadata=$5,financial_ciphertext=$6 WHERE workspace_id=wallet.current_workspace_id() AND id=$1`,
        [
          id,
          stored.plain?.amount_minor ?? null,
          stored.plain?.description ?? null,
          stored.plain?.balance_after_minor ?? null,
          stored.plain?.report_metadata ?? null,
          stored.ciphertext,
        ],
      );
    }
    return rows.length;
  }

  async migrateSourceEvidence(encrypted: boolean) {
    const rows = await this.db.query<{
      account_id: string;
      source_key: string;
      source_data: SourceEvidence;
      source_ciphertext: FinancialEnvelope | null;
    }>(
      `SELECT account_id,source_key,source_data,source_ciphertext
       FROM wallet.transaction_sources WHERE workspace_id=wallet.current_workspace_id()
         AND (source_ciphertext IS NOT NULL)<>$1 ORDER BY account_id,source_key LIMIT 50 FOR UPDATE SKIP LOCKED`,
      [encrypted],
    );
    for (const row of rows) {
      const recordId = sourceEvidenceRecordId(row.account_id, row.source_key);
      const entity = 'source-evidence';
      const value = await this.decodeFromStorage({
        entity,
        recordId,
        plain: row.source_data,
        ciphertext: row.source_ciphertext,
      });
      const { ciphertext } = await this.encodeForStorage({ entity, recordId, value, encrypted });
      await this.db.query(
        `UPDATE wallet.transaction_sources SET source_data=$3,source_ciphertext=$4
         WHERE workspace_id=wallet.current_workspace_id() AND account_id=$1 AND source_key=$2`,
        [
          row.account_id,
          row.source_key,
          ciphertext ? sourceEvidenceMetadata(value) : value,
          ciphertext,
        ],
      );
    }
    return rows.length;
  }

  async hasPendingMigration(encrypted: boolean) {
    const checks = financialCopies.map(
      ({
        table,
        column,
        numeric,
        nullable,
        cipherColumn = numeric ? 'amount_ciphertext' : `${column}_ciphertext`,
      }) =>
        `EXISTS (SELECT 1 FROM wallet.${table} WHERE workspace_id=wallet.current_workspace_id()
         AND (${cipherColumn} IS NOT NULL)<>$1
         ${nullable ? `AND (${column} IS NOT NULL OR ${cipherColumn} IS NOT NULL)` : ''})`,
    );
    for (const table of [...Object.keys(financialAmountColumns), 'ledger_daily_totals'])
      checks.push(
        `EXISTS (SELECT 1 FROM wallet.${table} WHERE workspace_id=wallet.current_workspace_id()
         AND (amounts_ciphertext IS NOT NULL)<>$1
         ${table === 'import_batches' ? "AND report_type='account_statement'" : ''})`,
      );
    checks.push(`EXISTS (SELECT 1 FROM wallet.import_items
      WHERE workspace_id=wallet.current_workspace_id() AND (financial_ciphertext IS NOT NULL)<>$1)`);
    checks.push(`EXISTS (SELECT 1 FROM wallet.transaction_sources
      WHERE workspace_id=wallet.current_workspace_id() AND (source_ciphertext IS NOT NULL)<>$1)`);
    const [row] = await this.db.query<{ pending: boolean }>(
      `SELECT ${checks.join(' OR ')} AS pending`,
      [encrypted],
    );
    return row.pending;
  }

  async fingerprint(value: string) {
    const { key } = await this.dek();
    const workspace = this.db.workspaceId;
    const blindIndexKey = Buffer.from(
      hkdfSync('sha256', key, Buffer.from(this.db.userId), 'plannedwallet:invoice-dedupe:v1', 32),
    );
    return createHmac('sha256', blindIndexKey).update(`${workspace}:${value}`).digest('hex');
  }
}
