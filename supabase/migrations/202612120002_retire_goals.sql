DROP TABLE wallet.goal_allocations;
DROP TABLE wallet.savings_goals;
ALTER TABLE wallet.alert_preferences DROP COLUMN goals;
DELETE FROM wallet.financial_alerts WHERE kind='goal';
DELETE FROM wallet.command_receipts WHERE operation LIKE 'goal.%';
DELETE FROM wallet.actor_audit WHERE entity IN ('savings_goals', 'goal_allocations');
