import type { FinancialEnvelope } from '../../../core/crypto/financial-crypto.js';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../core/database/index.js';
import type { BackupMonthlyPlan } from '../../../core/integration/index.js';
export interface SavedMonthlyPlan extends BackupMonthlyPlan {
  id: string;
  version: number;
}
@Injectable()
export class PlanningRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}
  async openingOverride(month: string): Promise<number | null> {
    const [row] = await this.db.query(
      'SELECT amount_minor, amount_ciphertext FROM wallet.planning_opening_overrides WHERE workspace_id=wallet.current_workspace_id() AND month=$1',
      [`${month}-01`],
    );
    if (!row) return null;
    return this.decodeOpeningAmount(month, row);
  }

  private async decodeOpeningAmount(
    month: string,
    row: { amount_minor?: unknown; amount_ciphertext?: FinancialEnvelope | null },
  ): Promise<number> {
    const amount = Number(
      await this.db.restoreProtectedPayload(
        'planning-opening',
        month,
        row.amount_minor,
        row.amount_ciphertext ?? null,
      ),
    );
    if (!Number.isSafeInteger(amount)) throw new Error('Invalid planning opening amount.');
    return amount;
  }

  async saveOpeningOverride(month: string, amount: number | null) {
    if (amount === null) {
      await this.db.query(
        'DELETE FROM wallet.planning_opening_overrides WHERE workspace_id=wallet.current_workspace_id() AND month=$1',
        [`${month}-01`],
      );
      return;
    }
    const [existing] = await this.db.query(
      'SELECT amount_ciphertext IS NOT NULL AS encrypted FROM wallet.planning_opening_overrides WHERE workspace_id=wallet.current_workspace_id() AND month=$1 FOR UPDATE',
      [`${month}-01`],
    );
    const { ciphertext: envelope } = await this.db.prepareProtectedPayload(
      'planning-opening',
      month,
      amount,
      existing?.encrypted === true,
    );
    await this.db.query(
      `INSERT INTO wallet.planning_opening_overrides(month,amount_minor,amount_ciphertext) VALUES($1,$2,$3)
      ON CONFLICT(workspace_id,month) DO UPDATE SET amount_minor=EXCLUDED.amount_minor,amount_ciphertext=EXCLUDED.amount_ciphertext`,
      [`${month}-01`, envelope ? null : amount, envelope],
    );
  }

  async lock(month: string) {
    await this.db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || wallet.current_workspace_id()::text,0))",
      [`${this.db.userId}:planning:${month}`],
    );
  }
  private async readPlanAmount(
    entity: string,
    id: string,
    plain: string | number | null,
    encrypted: FinancialEnvelope | null,
  ): Promise<number | null> {
    const value = await this.db.restoreProtectedPayload(entity, id, plain, encrypted);
    return value === null ? null : Number(value);
  }

  async find(month: string): Promise<SavedMonthlyPlan | null> {
    const [row] = await this.db.query(
      'SELECT id,month::text,contribution_minor,contribution_ciphertext,notes,card_plans,card_plans_ciphertext,disabled_category_ids,version FROM wallet.monthly_plans WHERE user_id=$1 AND month=$2',
      [this.db.userId, `${month}-01`],
    );
    if (!row) return null;
    const lines = await this.db.query(
      'SELECT category_id,amount_minor,amount_ciphertext FROM wallet.monthly_plan_lines WHERE user_id=$1 AND plan_id=$2 ORDER BY category_id',
      [this.db.userId, row.id],
    );
    return {
      id: row.id,
      month,
      version: row.version,
      notes: row.notes,
      cardPlans: await this.db.restoreProtectedPayload<BackupMonthlyPlan['cardPlans']>(
        'monthly-plan-cards',
        row.id,
        row.card_plans ?? [],
        row.card_plans_ciphertext,
      ),
      disabledCategoryIds: row.disabled_category_ids ?? [],
      contribution: await this.readPlanAmount(
        'plan-contribution',
        row.id,
        row.contribution_minor,
        row.contribution_ciphertext,
      ),
      lines: await Promise.all(
        lines.map(async (line) => ({
          categoryId: line.category_id,
          amount: (await this.readPlanAmount(
            'plan-line',
            `${row.id}:${line.category_id}`,
            line.amount_minor,
            line.amount_ciphertext,
          ))!,
        })),
      ),
    };
  }
  private async writePlanAmounts(id: string, plan: BackupMonthlyPlan, encrypted: boolean) {
    const contribution =
      plan.contribution === null
        ? null
        : (
            await this.db.prepareProtectedPayload(
              'plan-contribution',
              id,
              plan.contribution,
              encrypted,
            )
          ).ciphertext;
    await this.db.query(
      'UPDATE wallet.monthly_plans SET contribution_minor=$2, contribution_ciphertext=$3 WHERE id=$1',
      [id, contribution ? null : plan.contribution, contribution],
    );
    await this.db.query('DELETE FROM wallet.monthly_plan_lines WHERE user_id=$1 AND plan_id=$2', [
      this.db.userId,
      id,
    ]);
    for (const line of plan.lines) {
      const { ciphertext } = await this.db.prepareProtectedPayload(
        'plan-line',
        `${id}:${line.categoryId}`,
        line.amount,
        encrypted,
      );
      await this.db.query(
        `INSERT INTO wallet.monthly_plan_lines(user_id,plan_id,category_id,amount_minor,amount_ciphertext)
         VALUES($1,$2,$3,$4,$5)`,
        [this.db.userId, id, line.categoryId, ciphertext ? null : line.amount, ciphertext],
      );
    }
  }

  async save(plan: BackupMonthlyPlan) {
    const [row] = await this.db.query<{
      id: string;
      amounts_encrypted: boolean;
      cards_encrypted: boolean;
    }>(
      `INSERT INTO wallet.monthly_plans(user_id,month,notes,disabled_category_ids) VALUES($1,$2,$3,$4)
      ON CONFLICT(user_id,workspace_id,month) DO UPDATE SET notes=EXCLUDED.notes,disabled_category_ids=EXCLUDED.disabled_category_ids,version=monthly_plans.version+1,updated_at=now()
      RETURNING id,contribution_ciphertext IS NOT NULL OR EXISTS (SELECT 1 FROM wallet.monthly_plan_lines l WHERE l.plan_id=monthly_plans.id AND l.amount_ciphertext IS NOT NULL) AS amounts_encrypted,card_plans_ciphertext IS NOT NULL AS cards_encrypted`,
      [this.db.userId, `${plan.month}-01`, plan.notes, plan.disabledCategoryIds ?? []],
    );
    await this.writePlanAmounts(row.id, plan, row.amounts_encrypted);
    const cards = await this.db.prepareProtectedPayload(
      'monthly-plan-cards',
      row.id,
      plan.cardPlans ?? [],
      row.cards_encrypted,
    );
    await this.db.query(
      'UPDATE wallet.monthly_plans SET card_plans=$2,card_plans_ciphertext=$3 WHERE id=$1',
      [row.id, cards.ciphertext ? null : JSON.stringify(cards.plain), cards.ciphertext],
    );
  }
  async exportRecords(): Promise<BackupMonthlyPlan[]> {
    const rows = await this.db.query(
      'SELECT month::text FROM wallet.monthly_plans WHERE user_id=$1 ORDER BY month',
      [this.db.userId],
    );
    const plans: BackupMonthlyPlan[] = [];
    for (const row of rows) {
      const plan = (await this.find(row.month.slice(0, 7)))!;
      plans.push({
        month: plan.month,
        notes: plan.notes,
        contribution: plan.contribution,
        lines: plan.lines,
        cardPlans: plan.cardPlans,
        ...(plan.disabledCategoryIds?.length
          ? { disabledCategoryIds: plan.disabledCategoryIds }
          : {}),
      });
    }
    return plans;
  }
}
