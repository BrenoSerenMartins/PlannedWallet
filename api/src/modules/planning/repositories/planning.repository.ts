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
      'SELECT amount_minor FROM wallet.planning_opening_overrides WHERE workspace_id=wallet.current_workspace_id() AND month=$1',
      [`${month}-01`],
    );
    return row ? Number(row.amount_minor) : null;
  }

  async saveOpeningOverride(month: string, amount: number | null) {
    if (amount === null) {
      await this.db.query(
        'DELETE FROM wallet.planning_opening_overrides WHERE workspace_id=wallet.current_workspace_id() AND month=$1',
        [`${month}-01`],
      );
      return;
    }
    await this.db.query(
      `INSERT INTO wallet.planning_opening_overrides(month,amount_minor) VALUES($1,$2)
      ON CONFLICT(workspace_id,month) DO UPDATE SET amount_minor=EXCLUDED.amount_minor`,
      [`${month}-01`, amount],
    );
  }

  async lock(month: string) {
    await this.db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || wallet.current_workspace_id()::text,0))",
      [`${this.db.userId}:planning:${month}`],
    );
  }
  async find(month: string): Promise<SavedMonthlyPlan | null> {
    const [row] = await this.db.query(
      'SELECT id,month::text,contribution_minor,notes,card_plans,disabled_category_ids,version FROM wallet.monthly_plans WHERE user_id=$1 AND month=$2',
      [this.db.userId, `${month}-01`],
    );
    if (!row) return null;
    const lines = await this.db.query(
      'SELECT category_id,amount_minor FROM wallet.monthly_plan_lines WHERE user_id=$1 AND plan_id=$2 ORDER BY category_id',
      [this.db.userId, row.id],
    );
    return {
      id: row.id,
      month,
      version: row.version,
      notes: row.notes,
      cardPlans: row.card_plans ?? [],
      disabledCategoryIds: row.disabled_category_ids ?? [],
      contribution: row.contribution_minor === null ? null : Number(row.contribution_minor),
      lines: lines.map((l) => ({ categoryId: l.category_id, amount: Number(l.amount_minor) })),
    };
  }
  async save(plan: BackupMonthlyPlan) {
    const [row] = await this.db.query(
      `INSERT INTO wallet.monthly_plans(user_id,month,contribution_minor,notes,card_plans,disabled_category_ids) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(user_id,workspace_id,month) DO UPDATE SET contribution_minor=EXCLUDED.contribution_minor,notes=EXCLUDED.notes,card_plans=EXCLUDED.card_plans,disabled_category_ids=EXCLUDED.disabled_category_ids,version=monthly_plans.version+1,updated_at=now() RETURNING id`,
      [
        this.db.userId,
        `${plan.month}-01`,
        plan.contribution,
        plan.notes,
        JSON.stringify(plan.cardPlans ?? []),
        plan.disabledCategoryIds ?? [],
      ],
    );
    await this.db.query('DELETE FROM wallet.monthly_plan_lines WHERE user_id=$1 AND plan_id=$2', [
      this.db.userId,
      row.id,
    ]);
    for (const line of plan.lines)
      await this.db.query(
        'INSERT INTO wallet.monthly_plan_lines(user_id,plan_id,category_id,amount_minor) VALUES($1,$2,$3,$4)',
        [this.db.userId, row.id, line.categoryId, line.amount],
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
