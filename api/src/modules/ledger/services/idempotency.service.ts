import { ConflictException, Inject, Injectable, BadRequestException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseService } from '../../../core/database/index.js';
@Injectable()
export class IdempotencyService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}
  async execute<T>(
    operation: string,
    key: string,
    input: unknown,
    action: () => Promise<T>,
  ): Promise<T> {
    if (!key || key.length > 120)
      throw new BadRequestException('Uma chave de confirmação é obrigatória.');
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      this.db.userId + operation + key,
    ]);
    const [receipt] = await this.db.queryProtected(
      { entity: 'command-receipt', operation: 'read' },
      'SELECT id,request_hash,result AS payload,result_ciphertext AS payload_ciphertext FROM wallet.command_receipts WHERE user_id=$1 AND operation=$2 AND idempotency_key=$3',
      [this.db.userId, operation, key],
    );
    if (receipt) {
      if (receipt.request_hash !== hash)
        throw new ConflictException('Esta chave já foi usada para outra operação.');
      return receipt.payload;
    }
    const result = await action();
    const id = randomUUID();
    await this.db.queryProtected(
      { entity: 'command-receipt', operation: 'write', recordId: id, value: result },
      'INSERT INTO wallet.command_receipts(id,user_id,operation,idempotency_key,request_hash,result,result_ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, this.db.userId, operation, key, hash],
    );
    return result;
  }
}
