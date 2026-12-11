ALTER TABLE wallet.workspaces ADD COLUMN onboarding_pending boolean NOT NULL DEFAULT false;
GRANT UPDATE(onboarding_pending,name) ON wallet.workspaces TO plannedwallet_runtime;
