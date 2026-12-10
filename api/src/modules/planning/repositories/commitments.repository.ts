import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';
import { isoDate } from '../../../core/rest/index.js';
import type { CommitmentSchedule, CommitmentRecord } from '../../../core/integration/index.js';
import type { SaveCommitmentDto } from '../dto/commitments.dto.js';
@Injectable()
export class CommitmentsRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async lock() {
    await this.db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1 || ':commitments:' || wallet.current_workspace_id()::text,0))",
      [this.db.userId],
    );
  }
  async schedules(): Promise<CommitmentSchedule[]> {
    const rows = await this.db.query(
      'SELECT * FROM wallet.commitment_schedules WHERE user_id=$1 ORDER BY start_date,id',
      [this.db.userId],
    );
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        accountId: r.account_id,
        categoryId: r.category_id,
        description: r.description,
        amount: Number(
          await this.db.restoreProtectedPayload(
            'commitment-amount',
            r.id,
            r.amount_minor,
            r.amount_ciphertext,
          ),
        ),
        transactionType: r.transaction_type,
        frequency: r.frequency,
        startDate: isoDate(r.start_date),
        endDate: r.end_date ? isoDate(r.end_date) : null,
        endedOn: r.ended_on ? isoDate(r.ended_on) : null,
        version: r.version,
      })),
    );
  }
  async records(): Promise<CommitmentRecord[]> {
    const rows = await this.db.query(
      'SELECT * FROM wallet.commitment_occurrences WHERE user_id=$1 ORDER BY due_date,schedule_id',
      [this.db.userId],
    );
    return Promise.all(
      rows.map(async (r) => ({
        scheduleId: r.schedule_id,
        dueDate: isoDate(r.due_date),
        status: r.status,
        transactionId: r.transaction_id,
        snapshot: await this.db.restoreProtectedPayload(
          'commitment-snapshot',
          r.id,
          r.snapshot,
          r.snapshot_ciphertext,
        ),
      })),
    );
  }
  async create(input: SaveCommitmentDto) {
    const id = randomUUID();
    const { ciphertext } = await this.db.prepareProtectedPayload(
      'commitment-amount',
      id,
      input.amount,
    );
    await this.db.query(
      `INSERT INTO wallet.commitment_schedules(id,user_id,account_id,category_id,description,
       amount_minor,transaction_type,frequency,start_date,end_date,amount_ciphertext)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        id,
        this.db.userId,
        input.accountId,
        input.categoryId ?? null,
        input.description.trim(),
        ciphertext ? null : input.amount,
        input.transactionType,
        input.frequency,
        input.startDate,
        input.endDate ?? null,
        ciphertext,
      ],
    );
    return id;
  }
  async update(id: string, input: SaveCommitmentDto) {
    const [row] = await this.db.query(
      'SELECT amount_ciphertext IS NOT NULL AS encrypted FROM wallet.commitment_schedules WHERE user_id=$1 AND id=$2 FOR UPDATE',
      [this.db.userId, id],
    );
    const { ciphertext } = await this.db.prepareProtectedPayload(
      'commitment-amount',
      id,
      input.amount,
      row?.encrypted === true,
    );
    await this.db.query(
      'UPDATE wallet.commitment_schedules SET category_id=$3,description=$4,amount_minor=$5,amount_ciphertext=$7,end_date=$6,version=version+1 WHERE user_id=$1 AND id=$2',
      [
        this.db.userId,
        id,
        input.categoryId ?? null,
        input.description.trim(),
        ciphertext ? null : input.amount,
        input.endDate ?? null,
        ciphertext,
      ],
    );
  }
  async end(id: string, today: string) {
    await this.db.query(
      'UPDATE wallet.commitment_schedules SET ended_on=$3,version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id, today],
    );
  }
  async record(row: CommitmentRecord) {
    await this.lock();
    const [existing] = await this.db.query(
      'SELECT id,snapshot_ciphertext IS NOT NULL AS encrypted FROM wallet.commitment_occurrences WHERE user_id=$1 AND schedule_id=$2 AND due_date=$3 FOR UPDATE',
      [this.db.userId, row.scheduleId, row.dueDate],
    );
    const id = existing?.id ?? randomUUID();
    const stored = await this.db.prepareProtectedPayload(
      'commitment-snapshot',
      id,
      row.snapshot,
      existing?.encrypted === true,
    );
    await this.db.query(
      `INSERT INTO wallet.commitment_occurrences(id,user_id,schedule_id,due_date,status,transaction_id,snapshot,snapshot_ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id,workspace_id,schedule_id,due_date) DO UPDATE SET status=EXCLUDED.status,transaction_id=EXCLUDED.transaction_id,snapshot=EXCLUDED.snapshot,snapshot_ciphertext=EXCLUDED.snapshot_ciphertext`,
      [
        id,
        this.db.userId,
        row.scheduleId,
        row.dueDate,
        row.status,
        row.transactionId,
        stored.ciphertext ? null : JSON.stringify(stored.plain),
        stored.ciphertext,
      ],
    );
    await this.bump(row.scheduleId);
  }
  async reopen(id: string, date: string) {
    await this.db.query(
      'DELETE FROM wallet.commitment_occurrences WHERE user_id=$1 AND schedule_id=$2 AND due_date=$3',
      [this.db.userId, id, date],
    );
    await this.bump(id);
  }
  private async bump(id: string) {
    await this.db.query(
      'UPDATE wallet.commitment_schedules SET version=version+1 WHERE user_id=$1 AND id=$2',
      [this.db.userId, id],
    );
  }
}
