import { readAccountDailyTotals } from '../../database/account-daily-totals.js';
import {
  readTransactionAmount,
  type StoredTransactionAmount,
} from '../../database/transaction-amount.js';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { TestDatabase } from '../../../../test/database-harness.js';
import { FinancialCryptoJobs } from '../financial-crypto-jobs.js';
import { FinancialCryptoService } from '../financial-crypto.js';

it('resumes a bounded workspace migration and converts the same records back', async () => {
  const db = new TestDatabase();
  await db.initialize();
  try {
    const {
      rows: [workspace],
    } = await db.engine.query<{ id: string }>(
      'SELECT id FROM wallet.workspaces WHERE user_id=$1 AND is_default',
      [db.user],
    );
    const crypto = new FinancialCryptoService(db.service, {
      appDataKey: Buffer.alloc(32, 7).toString('base64'),
    } as never);
    crypto.onModuleInit();
    const assetId = randomUUID();
    await db.forUser(db.user, async () => {
      await db.service.query(
        `INSERT INTO wallet.restore_batches(id,user_id,payload)
         SELECT gen_random_uuid(),$1,jsonb_build_object('amount',value)
         FROM generate_series(1,51) value`,
        [db.user],
      );
      await db.service.query(
        `INSERT INTO wallet.wealth_items(id,user_id,name,kind,value_minor,valuation_date)
         VALUES($1,$2,'Job test asset','asset',1750,'2026-12-01')`,
        [assetId, db.user],
      );
    });
    await db.engine.exec('SET ROLE plannedwallet_runtime');
    try {
      let jobs = new FinancialCryptoJobs(db.service, crypto);
      const queued = await jobs.schedule(db.user, workspace.id, true);
      expect(queued).toMatchObject({ status: 'queued', converted: '0' });
      expect(await jobs.schedule(db.user, workspace.id, true)).toEqual(queued);
      await expect(jobs.schedule(db.other, workspace.id, false)).rejects.toThrow();
      await jobs.runMigrationCron();
      expect(await jobs.status(db.user, workspace.id)).toMatchObject({
        status: 'running',
        converted: '51',
      });

      await db.service.forUser(
        db.user,
        async () => {
          const [asset] = await db.service.query(
            'SELECT value_minor,amounts_ciphertext FROM wallet.wealth_items WHERE id=$1',
            [assetId],
          );
          expect(asset.value_minor).toBeNull();
          expect(
            await db.service.restoreProtectedPayload(
              'wealth_items',
              assetId,
              null,
              asset.amounts_ciphertext,
            ),
          ).toEqual([1750]);
          const id = randomUUID();
          await db.service.queryProtected(
            { entity: 'restore-preview', operation: 'write', recordId: id, value: { amount: 99 } },
            'INSERT INTO wallet.restore_batches(id,user_id,payload,payload_ciphertext) VALUES($1,$2,$3,$4)',
            [id, db.user],
          );
        },
        false,
        workspace.id,
      );

      jobs = new FinancialCryptoJobs(db.service, crypto);
      await jobs.runMigrationCron();
      expect(await jobs.status(db.user, workspace.id)).toMatchObject({
        status: 'completed',
        converted: '52',
      });

      const wrongKey = new FinancialCryptoService(db.service, {
        appDataKey: Buffer.alloc(32, 8).toString('base64'),
      } as never);
      const failingJobs = new FinancialCryptoJobs(db.service, wrongKey);
      await failingJobs.schedule(db.user, workspace.id, false);
      await failingJobs.runMigrationCron();
      expect(await jobs.status(db.user, workspace.id)).toMatchObject({
        status: 'failed',
        errorCode: 'migration_failed',
        converted: '0',
      });

      await jobs.schedule(db.user, workspace.id, false);
      await jobs.runMigrationCron();
      await jobs.runMigrationCron();
      expect(await jobs.status(db.user, workspace.id)).toMatchObject({
        status: 'completed',
        encrypted: false,
        converted: '53',
      });
      await db.service.forUser(
        db.user,
        async () => {
          const [result] = await db.service.query(
            "SELECT count(*)::int AS count, sum((payload->>'amount')::int)::int AS total FROM wallet.restore_batches WHERE payload_ciphertext IS NULL",
          );
          const [asset] = await db.service.query(
            'SELECT value_minor::text,amounts_ciphertext FROM wallet.wealth_items WHERE id=$1',
            [assetId],
          );
          expect(asset).toEqual({ value_minor: '1750', amounts_ciphertext: null });
          expect(result).toEqual({ count: 52, total: 1425 });
        },
        true,
        workspace.id,
      );
    } finally {
      await db.engine.exec('RESET ROLE');
    }
  } finally {
    await db.close();
  }
});

it('converts an active amount in both directions without changing the daily total', async () => {
  const db = new TestDatabase();
  await db.initialize();
  try {
    const {
      rows: [workspace],
    } = await db.engine.query<{ id: string }>(
      'SELECT id FROM wallet.workspaces WHERE user_id=$1 AND is_default',
      [db.user],
    );
    const crypto = new FinancialCryptoService(db.service, {
      appDataKey: Buffer.alloc(32, 7).toString('base64'),
    } as never);
    crypto.onModuleInit();
    const accountId = randomUUID();
    const transactionId = randomUUID();
    await db.forUser(db.user, async () => {
      await db.service.query(
        `INSERT INTO wallet.financial_accounts(id,user_id,name,institution,type,opening_balance_minor,opening_date)
         VALUES($1,$2,'Migration test','other','checking',2000,'2026-01-01')`,
        [accountId, db.user],
      );
      await db.service.query(
        `INSERT INTO wallet.transactions(id,user_id,account_id,description,transaction_type,transaction_date,amount_minor)
         VALUES($1,$2,$3,'Migration test','expense','2026-01-02',-1250)`,
        [transactionId, db.user, accountId],
      );
    });
    await db.engine.exec('SET ROLE plannedwallet_runtime');
    try {
      const jobs = new FinancialCryptoJobs(db.service, crypto);
      for (const encrypted of [true, false]) {
        await jobs.schedule(db.user, workspace.id, encrypted);
        if (encrypted) {
          await db.service.forUser(
            db.user,
            () => db.service.query("UPDATE wallet.financial_crypto_jobs SET status='completed'"),
            false,
            workspace.id,
          );
        }
        await jobs.runMigrationCron();
        expect(await jobs.status(db.user, workspace.id)).toMatchObject({
          status: 'completed',
          encrypted,
        });
        await db.service.forUser(
          db.user,
          async () => {
            const [stored] = await db.service.query<StoredTransactionAmount>(
              'SELECT id,amount_minor::text,amount_ciphertext FROM wallet.transactions WHERE id=$1',
              [transactionId],
            );
            expect(stored).toMatchObject(
              encrypted
                ? { amount_minor: null, amount_ciphertext: expect.objectContaining({ v: 2 }) }
                : { amount_minor: '-1250', amount_ciphertext: null },
            );
            expect(await readTransactionAmount(db.service, stored)).toBe(-1250n);
            expect(
              (await readAccountDailyTotals(db.service, [accountId], '2026-01-03')).get(accountId),
            ).toBe(-1250n);
          },
          true,
          workspace.id,
        );
      }
    } finally {
      await db.engine.exec('RESET ROLE');
    }
  } finally {
    await db.close();
  }
});
