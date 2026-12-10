import { readTransactionAmount } from './transaction-amount.js';
import { Global, Inject, Injectable, Logger, Module, type OnModuleDestroy } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { requireUuid } from '../rest/index.js';
import { Configuration } from '../config/index.js';
import { databaseReadinessFailure } from './readiness-failure.js';
import type { ProtectedPayloadCodec, ProtectedPayloadOperation } from './protected-payload.js';
import type {
  StoredTransactionActionChange,
  TransactionActionEvent,
  TransactionActionHandler,
  TransactionActionType,
} from './transaction-action.js';
export interface SqlConnection {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount?: number | null }>;
}
interface UserTransaction {
  actorId: string;
  role: string;
  userId: string;
  workspaceId: string | null;
  connection: SqlConnection;
  rollbackOnly?: Error;
  transactionActionActive?: boolean;
}
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool | null;
  private readonly logger = new Logger(DatabaseService.name);
  private readinessState: string | undefined;
  private readonly requestedWorkspace = new AsyncLocalStorage<string | undefined>();
  private readonly requestedReadOnly = new AsyncLocalStorage<boolean>();
  private readonly workspaceWriteFinalizers: Array<() => Promise<void>> = [];

  private protectedPayloadCodec?: ProtectedPayloadCodec;

  registerProtectedPayloadCodec(codec: ProtectedPayloadCodec) {
    this.protectedPayloadCodec = codec;
  }

  async prepareProtectedPayload(
    entity: string,
    recordId: string,
    value: unknown,
    preserveCiphertext = false,
  ) {
    const [workspace] = await this.query<{ encrypt_financial_writes: boolean }>(
      'SELECT encrypt_financial_writes FROM wallet.workspaces WHERE id=$1 AND user_id=$2 FOR SHARE',
      [this.workspaceId, this.userId],
    );
    if (!workspace) throw new Error('Financial write policy is unavailable.');
    if (!workspace.encrypt_financial_writes && !preserveCiphertext)
      return { plain: value, ciphertext: null };
    if (!this.protectedPayloadCodec) throw new Error('Financial payload codec is unavailable.');
    const ciphertext = await this.protectedPayloadCodec.encode(entity, recordId, value);
    return { plain: null, ciphertext };
  }

  async restoreProtectedPayload<T>(
    entity: string,
    recordId: string,
    plain: T,
    ciphertext: object | null,
  ): Promise<T> {
    if (ciphertext == null) return plain;
    if (!this.protectedPayloadCodec) throw new Error('Financial payload codec is unavailable.');
    return (await this.protectedPayloadCodec.decode(entity, recordId, ciphertext)) as T;
  }

  async queryProtected(
    operation: ProtectedPayloadOperation,
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResultRow[]> {
    const { entity } = operation;
    if (operation.operation === 'write') {
      const { plain, ciphertext } = await this.prepareProtectedPayload(
        entity,
        operation.recordId,
        operation.value,
      );
      return this.query(sql, [...values, ciphertext ? null : JSON.stringify(plain), ciphertext]);
    }

    // Protected payloads must never be opened outside a verified workspace.
    if (!this.scope.getStore()?.workspaceId)
      throw new BadRequestException('Selecione um espaço financeiro.');
    const rows = await this.query(sql, values);
    return Promise.all(
      rows.map(async (row) => {
        const recordId =
          typeof row.id === 'string'
            ? row.id
            : Array.isArray(row.id) &&
                row.id.every((part) => part === null || typeof part === 'string')
              ? JSON.stringify(row.id)
              : null;
        if (!('payload_ciphertext' in row) || !('payload' in row) || recordId === null)
          throw new Error('Protected payload query omitted required columns.');
        const { payload_ciphertext: ciphertext, ...data } = row;
        if (ciphertext == null) return data;
        if (data.payload !== null)
          throw new Error('Protected payload has more than one stored representation.');
        const payload = await this.restoreProtectedPayload(
          entity,
          recordId,
          data.payload,
          ciphertext,
        );
        return { ...data, payload };
      }),
    );
  }

  private readonly transactionActionHandlers = new Map<
    TransactionActionType,
    Set<TransactionActionHandler>
  >();

  onTransactionAction(type: TransactionActionType, handler: TransactionActionHandler) {
    const handlers =
      this.transactionActionHandlers.get(type) ?? new Set<TransactionActionHandler>();
    handlers.add(handler);
    this.transactionActionHandlers.set(type, handlers);
    return () => handlers.delete(handler);
  }

  async runTransactionAction<T>(type: TransactionActionType, action: () => Promise<T>): Promise<T> {
    const scope = this.scope.getStore();
    if (!scope?.workspaceId)
      throw new Error('Transaction action requires a workspace transaction.');
    if (scope.transactionActionActive) return action();
    const actionId = randomUUID();
    await this.query('SAVEPOINT transaction_action');
    scope.transactionActionActive = true;
    try {
      await this.query("SELECT set_config('wallet.transaction_action',$1,true)", [actionId]);
      const result = await action();
      await this.query("SELECT set_config('wallet.transaction_action','',true)");
      const changes = await this.query<StoredTransactionActionChange>(
        `DELETE FROM wallet.transaction_action_changes WHERE action_id=$1
         RETURNING transaction_id AS "transactionId",before_state AS "before",after_state AS "after"`,
        [actionId],
      );
      if (changes.length) {
        changes.sort((a, b) => a.transactionId.localeCompare(b.transactionId));
        const event = {
          actionId,
          type,
          workspaceId: scope.workspaceId,
          changes: await Promise.all(
            changes.map(async (change) => ({
              transactionId: change.transactionId,
              before: await this.openActionState(change.transactionId, change.before),
              after: await this.openActionState(change.transactionId, change.after),
            })),
          ),
        };
        await this.applyTransactionActionTotals(event);

        for (const handler of this.transactionActionHandlers.get(type) ?? []) await handler(event);
      }
      await this.query('RELEASE SAVEPOINT transaction_action');
      return result;
    } catch (error) {
      try {
        await this.query('ROLLBACK TO SAVEPOINT transaction_action');
        await this.query('RELEASE SAVEPOINT transaction_action');
      } catch {
        scope.rollbackOnly = new Error('Transaction action rollback failed.');
      }
      throw error;
    } finally {
      scope.transactionActionActive = false;
    }
  }

  private async openActionState(
    id: string,
    state: StoredTransactionActionChange['before'],
  ): Promise<TransactionActionEvent['changes'][number]['before']> {
    if (!state) return null;
    const { amountMinor, amountCiphertext, ...metadata } = state;
    if (amountMinor == null && amountCiphertext == null && state.reversedAt) return null;
    const amount = await readTransactionAmount(this, {
      id,
      amount_minor: amountMinor,
      amount_ciphertext: amountCiphertext,
    });
    return { ...metadata, amountMinor: amount.toString() };
  }

  async pendingProtectedTransactionChanges() {
    if (!this.scope.getStore()?.transactionActionActive) return [];
    return this.query<StoredTransactionActionChange>(
      `SELECT transaction_id AS "transactionId",before_state AS "before",after_state AS "after"
       FROM wallet.transaction_action_changes
       WHERE action_id=nullif(current_setting('wallet.transaction_action',true),'')::uuid
         AND (before_state->>'amountCiphertext' IS NOT NULL OR after_state->>'amountCiphertext' IS NOT NULL)`,
    );
  }

  private async applyTransactionActionTotals(event: TransactionActionEvent) {
    await this.query('SELECT wallet.apply_transaction_action_totals($1,$2,$3::jsonb)', [
      this.userId,
      event.workspaceId,
      JSON.stringify(event.changes),
    ]);
  }

  beforeWorkspaceWriteCommit(finalize: () => Promise<void>) {
    this.workspaceWriteFinalizers.push(finalize);
  }

  withWorkspace(id: string | undefined, next: () => void, readOnly = false) {
    this.requestedReadOnly.run(readOnly, () => this.requestedWorkspace.run(id, next));
  }
  private readonly scope = new AsyncLocalStorage<UserTransaction>();
  constructor(@Inject(Configuration) configuration: Configuration) {
    this.pool = configuration.databaseUrl
      ? new Pool({
          connectionString: configuration.databaseUrl,
          max: 5,
          ssl: configuration.ssl,
          connectionTimeoutMillis: 8000,
          statement_timeout: 15000,
        })
      : null;
    this.pool?.on('error', () => console.error('An idle database connection failed.'));
  }
  get actorId(): string {
    const scope = this.scope.getStore();
    if (!scope) throw new Error('A verified actor is required.');
    return scope.actorId;
  }
  requireOwner() {
    if (this.scope.getStore()?.role !== 'owner')
      throw new ForbiddenException('Apenas o proprietário pode executar esta ação.');
  }
  requireExport() {
    if (this.scope.getStore()?.role === 'reader')
      throw new ForbiddenException('Seu acesso permite apenas consultar este espaço.');
  }
  get userId(): string {
    const scope = this.scope.getStore();
    if (!scope) throw new Error('A verified user transaction is required.');
    return scope.userId;
  }
  get workspaceId(): string {
    const scope = this.scope.getStore();
    if (!scope?.workspaceId) throw new BadRequestException('Selecione um espaço financeiro.');
    return scope.workspaceId;
  }
  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    values: unknown[] = [],
  ): Promise<T[]> {
    const scope = this.scope.getStore();
    if (!scope) throw new Error('Unscoped database access is forbidden.');
    return (await scope.connection.query<T>(sql, values)).rows;
  }
  async forUser<T>(
    userId: string,
    action: () => Promise<T>,
    readOnly = false,
    workspaceId?: string | null,
    personal = false,
  ): Promise<T> {
    if (workspaceId !== null && this.requestedReadOnly.getStore()) readOnly = true;
    const current = this.scope.getStore();
    const selected =
      workspaceId === undefined
        ? current
          ? current.workspaceId
          : this.requestedWorkspace.getStore()
        : workspaceId;
    if (current) {
      if (current.actorId !== userId || current.workspaceId !== selected)
        throw new Error('Cannot change transaction owner.');
      try {
        return await action();
      } catch (error) {
        current.rollbackOnly =
          error instanceof Error ? error : new Error('Nested transaction failed.');
        throw error;
      }
    }
    if (!this.pool) throw new Error('RUNTIME_DATABASE_URL is not configured.');
    const connection = await this.pool.connect();
    try {
      const identity = await connection.query(
        'SELECT current_user AS role,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
      );
      if (
        identity.rows[0]?.role !== 'plannedwallet_runtime' ||
        identity.rows[0]?.rolsuper ||
        identity.rows[0]?.rolbypassrls
      )
        throw new Error('API requires the restricted plannedwallet_runtime database role.');
      await connection.query(
        readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN',
      );
      await connection.query("SELECT set_config('wallet.actor_id',$1,true)", [userId]);
      await connection.query("SELECT set_config('wallet.user_id', $1, true)", [userId]);
      let ownerId = userId,
        role = 'owner';
      if (selected !== null) {
        if (!selected) throw new BadRequestException('Selecione um espaço para continuar.');
        requireUuid(selected);
        const access = await connection.query('SELECT * FROM wallet.resolve_workspace($1,$2)', [
          selected,
          !readOnly && !personal,
        ]);
        if (!access.rows.length) {
          const readable = await connection.query(
            'SELECT * FROM wallet.resolve_workspace($1,false)',
            [selected],
          );
          if (readable.rows.length)
            throw new ForbiddenException('Seu acesso permite apenas consultar este espaço.');
          throw new NotFoundException('Espaço não encontrado.');
        }
        ownerId = access.rows[0].owner_id;
        role = access.rows[0].member_role;
        await connection.query("SELECT set_config('wallet.user_id',$1,true)", [ownerId]);
        await connection.query("SELECT set_config('wallet.workspace_id',$1,true)", [selected]);
      }
      const context: UserTransaction = {
        userId: ownerId,
        actorId: userId,
        role,
        connection,
        workspaceId: selected ?? null,
      };
      const result = await this.scope.run(context, action);
      if (context.rollbackOnly) throw context.rollbackOnly;
      if (!readOnly && context.workspaceId)
        await this.scope.run(context, async () => {
          for (const finalize of this.workspaceWriteFinalizers) await finalize();
        });
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  }
  async ready(): Promise<boolean> {
    if (!this.pool) return this.recordReadiness('RUNTIME_DATABASE_URL_MISSING');
    try {
      const r = await this.pool.query(
        'SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
      );
      const role = r.rows[0];
      return this.recordReadiness(
        role?.rolname === 'plannedwallet_runtime' && !role.rolsuper && !role.rolbypassrls
          ? 'READY'
          : 'RUNTIME_ROLE_INVALID',
      );
    } catch (error) {
      return this.recordReadiness(databaseReadinessFailure(error));
    }
  }
  private recordReadiness(state: string): boolean {
    if (state !== this.readinessState) {
      if (state === 'READY') this.logger.log('Database readiness: READY.');
      else this.logger.warn(`Database readiness failed: ${state}.`);
      this.readinessState = state;
    }
    return state === 'READY';
  }
  async onModuleDestroy() {
    await this.pool?.end();
  }
}
@Global()
@Module({ providers: [Configuration, DatabaseService], exports: [Configuration, DatabaseService] })
export class DatabaseModule {}
