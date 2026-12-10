import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../../core/database/index.js';
import type { BackupPayload } from '../../../core/integration/index.js';
@Injectable()
export class RestoreRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async create(payload: BackupPayload) {
    const id = randomUUID();
    await this.db.queryProtected(
      { entity: 'restore-preview', operation: 'write', recordId: id, value: payload },
      'INSERT INTO wallet.restore_batches(id,user_id,payload,payload_ciphertext) VALUES($1,$2,$3,$4)',
      [id, this.db.userId],
    );
    return id;
  }

  async find(id: string) {
    const [row] = await this.db.queryProtected(
      { entity: 'restore-preview', operation: 'read' },
      'SELECT * FROM wallet.restore_batches WHERE user_id=$1 AND id=$2 FOR UPDATE',
      [this.db.userId, id],
    );
    return row;
  }

  async confirm(id: string) {
    await this.db.queryProtected(
      { entity: 'restore-preview', operation: 'write', recordId: id, value: {} },
      "UPDATE wallet.restore_batches SET status='confirmed',confirmed_at=now(),payload=$3,payload_ciphertext=$4 WHERE user_id=$1 AND id=$2",
      [this.db.userId, id],
    );
  }
}
