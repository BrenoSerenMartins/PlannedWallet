CREATE TABLE wallet.user_tour_progress (
  user_id uuid NOT NULL DEFAULT wallet.actor_id() REFERENCES auth.users(id) ON DELETE CASCADE,
  tour_id text NOT NULL CHECK (tour_id ~ '^[a-z][a-z0-9-]{0,63}$'),
  outcome text NOT NULL CHECK (outcome IN ('completed', 'skipped')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, tour_id)
);

ALTER TABLE wallet.user_tour_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet.user_tour_progress FORCE ROW LEVEL SECURITY;

CREATE POLICY user_tour_progress_actor ON wallet.user_tour_progress TO plannedwallet_runtime
  USING (user_id = wallet.actor_id())
  WITH CHECK (user_id = wallet.actor_id());

GRANT SELECT, INSERT ON wallet.user_tour_progress TO plannedwallet_runtime;
