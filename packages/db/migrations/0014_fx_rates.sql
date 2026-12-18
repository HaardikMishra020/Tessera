-- 0014 Rate tables as configuration objects (Spec 02, T2.18; R2.22, R2.23)
-- A rate table is a configuration object of kind 'fx_rates', validated by fxRatesSchema in
-- @tessera/schemas and versioned, published and rolled back like pages, menus and filter sets.
-- Only the kind check changes: config_objects and config_object_versions keep their tenant_id
-- columns, their forced row-level security and their tenant_isolation policies from 0007, so the new
-- kind is isolated by the same policies with nothing to add.
--
-- The tenant's reporting currency lives in tenants.settings (jsonb since 0001, validated by
-- tenantSettingsSchema); it needs no column of its own.

ALTER TABLE config_objects DROP CONSTRAINT config_objects_kind_check;
ALTER TABLE config_objects
  ADD CONSTRAINT config_objects_kind_check
  CHECK (kind IN ('page', 'menu', 'filter_set', 'fx_rates'));
