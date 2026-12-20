-- Organization scope. The scheduler probes only these two live states.
-- Leave historical and paused work out of the index.
CREATE INDEX forgia_implementation_recovery_idx
  ON forgia_implementation (state, updated_at)
  WHERE state IN ('pushing', 'queued');
