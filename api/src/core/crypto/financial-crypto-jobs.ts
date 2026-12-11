import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DatabaseService } from '../database/index.js';
import { FinancialCryptoService } from './financial-crypto.js';

const systemActor = '00000000-0000-0000-0000-000000000000';

type MigrationJob = {
  id: string;
  encrypted: boolean;
  status: 'queued' | 'running' | 'completed' | 'failed';
  converted: string;
  errorCode: string | null;
};

@Injectable()
export class FinancialCryptoJobs implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FinancialCryptoJobs.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(FinancialCryptoService) private readonly crypto: FinancialCryptoService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.runMigrationCron(), 5_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async schedule(actorId: string, workspaceId: string, encrypted: boolean) {
    return this.db.forUser(
      actorId,
      async () => {
        this.db.requireOwner();
        if (encrypted) this.crypto.requireMigrationKey();
        await this.db.query('SELECT wallet.schedule_financial_crypto_job($1,$2)', [
          randomUUID(),
          encrypted,
        ]);
        return this.readJob();
      },
      false,
      workspaceId,
    );
  }

  async status(actorId: string, workspaceId: string) {
    return this.db.forUser(
      actorId,
      async () => {
        this.db.requireOwner();
        return this.readJob();
      },
      true,
      workspaceId,
    );
  }

  async configuration(actorId: string, workspaceId: string) {
    return this.db.forUser(
      actorId,
      async () => {
        this.db.requireOwner();
        const [workspace] = await this.db.query<{ encrypted: boolean }>(
          'SELECT encrypt_financial_writes AS encrypted FROM wallet.workspaces WHERE id=$1',
          [workspaceId],
        );
        return { encrypted: workspace.encrypted, job: await this.readJob() };
      },
      true,
      workspaceId,
    );
  }

  private async readJob() {
    const [job] = await this.db.query<MigrationJob>(
      `SELECT id,encrypted,status,converted::text,error_code AS "errorCode"
       FROM wallet.financial_crypto_jobs WHERE workspace_id=wallet.current_workspace_id()`,
    );
    return job ?? null;
  }

  async runMigrationCron() {
    if (this.running) return;
    this.running = true;
    try {
      const scopes = await this.db.forUser(
        systemActor,
        () =>
          this.db.query<{ actor_id: string; workspace_id: string }>(
            'SELECT * FROM wallet.pending_financial_crypto_scopes()',
          ),
        true,
        null,
      );
      for (const scope of scopes) {
        try {
          await this.processBatch(scope.actor_id, scope.workspace_id);
        } catch {
          this.logger.warn('Could not process a financial encryption migration batch.');
        }
      }
    } catch {
      this.logger.warn('Could not list pending financial encryption migrations.');
    } finally {
      this.running = false;
    }
  }

  private async processBatch(actorId: string, workspaceId: string) {
    let attempted: Pick<MigrationJob, 'id' | 'converted'> | undefined;
    try {
      await this.db.forUser(
        actorId,
        async () => {
          const [job] = await this.db.query<MigrationJob>(
            `SELECT id,encrypted,converted::text FROM wallet.financial_crypto_jobs
           WHERE workspace_id=wallet.current_workspace_id() AND (
               status IN ('queued','running')
               OR (status='completed' AND encrypted AND NOT transaction_amounts_migrated)
             )
           FOR UPDATE SKIP LOCKED`,
          );
          if (!job) return;
          attempted = job;
          if (job.encrypted) this.crypto.requireMigrationKey();
          const converted =
            (await this.crypto.migrateFinancialCopies(job.encrypted)) +
            (await this.crypto.migrateDailyTotals(job.encrypted)) +
            (await this.crypto.migrateNumericAmounts(job.encrypted)) +
            (await this.crypto.migrateImportItems(job.encrypted)) +
            (await this.crypto.migrateSourceEvidence(job.encrypted));
          const pending = await this.crypto.hasPendingMigration(job.encrypted);
          await this.db.query(
            `UPDATE wallet.financial_crypto_jobs SET converted=converted+$2,
           status=$3,transaction_amounts_migrated=($3::text='completed'),updated_at=clock_timestamp() WHERE id=$1`,
            [job.id, converted, pending ? 'running' : 'completed'],
          );
        },
        false,
        workspaceId,
      );
    } catch (error) {
      if (!attempted) throw error;
      const code = (error as { code?: string } | null)?.code;
      if (code === '40001' || code === '40P01' || code === '55P03') return;
      const { id, converted } = attempted;
      await this.db.forUser(
        actorId,
        () =>
          this.db.query(
            `UPDATE wallet.financial_crypto_jobs SET status='failed',error_code='migration_failed',
         updated_at=clock_timestamp() WHERE id=$1 AND converted=$2 AND (status IN ('queued','running') OR (status='completed' AND encrypted AND NOT transaction_amounts_migrated))`,
            [id, converted],
          ),
        false,
        workspaceId,
      );
    }
  }
}
