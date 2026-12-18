-- Tenant provisioning from the application (Spec 01, T1.15, R1.36).
-- The platform administrator creates tenants through the API, which connects as the application
-- role. That role may insert tenants and tenant_routing (migration 0003) but cannot create the
-- tenant's records partition: CREATE TABLE ... PARTITION OF needs ownership of `records`, which the
-- migration role holds. The function is therefore redefined to run with its definer's rights. It
-- takes one uuid, builds the partition name itself, qualifies every object and executes nothing
-- from its caller, so the escalation is limited to creating that one partition. search_path is
-- pinned, as every SECURITY DEFINER function's must be.
CREATE OR REPLACE FUNCTION app.ensure_records_partition(p_tenant_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  part text := 'records_' || replace(p_tenant_id::text, '-', '');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = part
  ) THEN
    EXECUTE format('CREATE TABLE public.%I PARTITION OF public.records FOR VALUES IN (%L)', part, p_tenant_id);
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.ensure_records_partition(uuid) TO tessera;
