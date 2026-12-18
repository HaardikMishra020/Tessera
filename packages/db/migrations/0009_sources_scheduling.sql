-- 0009 Data sources with streams, checkpoints, schedules and health (Spec 02, T2.3; R2.5, R2.7 to R2.9)
-- Extends the Spec 01 tables rather than replacing them: the upload sources created by Spec 01
-- (connector_type 'upload', config {entityTypeId}) keep working with the defaults below.

ALTER TABLE data_sources
  ADD COLUMN stream       text NOT NULL DEFAULT 'default',
  ADD COLUMN checkpoint   jsonb,
  ADD COLUMN last_run_at  timestamptz,
  ADD COLUMN health       text NOT NULL DEFAULT 'unknown'
    CHECK (health IN ('healthy', 'warning', 'failing', 'unknown'));
CREATE INDEX data_sources_tenant_status_idx ON data_sources (tenant_id, status);

-- A run requested while another run of the same source is still running is recorded and skipped (R2.8).
ALTER TABLE connector_runs DROP CONSTRAINT connector_runs_status_check;
ALTER TABLE connector_runs
  ADD CONSTRAINT connector_runs_status_check
  CHECK (status IN ('running', 'succeeded', 'failed', 'skipped'));
-- connector_runs_source_idx (source_id, started_at DESC) exists since 0005 and serves the run history.

-- The worker's scheduler reconciles BullMQ job schedulers with every tenant's schedules in one pass.
-- The application role cannot read across tenants (row-level security is forced), so this function
-- runs with its definer's rights and returns the minimum the reconciler needs: which active, unpaused,
-- interval or cron sources exist, with their schedule document. No configuration, no secrets.
-- search_path is pinned, as every SECURITY DEFINER function's must be.
CREATE OR REPLACE FUNCTION app.list_scheduled_sources()
RETURNS TABLE (id uuid, tenant_id uuid, schedule jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.id, s.tenant_id, s.schedule
  FROM public.data_sources s
  WHERE s.status = 'active'
    AND s.schedule IS NOT NULL
    AND s.schedule->>'kind' IN ('interval', 'cron')
    AND COALESCE((s.schedule->>'paused')::boolean, false) = false
$$;
GRANT EXECUTE ON FUNCTION app.list_scheduled_sources() TO tessera;
