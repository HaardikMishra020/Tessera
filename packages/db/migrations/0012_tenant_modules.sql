-- 0012 Modules per tenant (Spec 06, T6.1; R6.1 to R6.5)
-- One row per tenant and customer module the tenant has ever enabled. Platform modules (manifest
-- flag `platform: true`: the core BI module and the connector modules) are enabled for every tenant
-- by the application and need no row. Disabling keeps the row with enabled = false, so the module's
-- configuration and data stay and re-enabling restores them unchanged. seeded_at records the first
-- enable, which seeded the module's pages and menus as drafts; later enables seed nothing (R6.3).

CREATE TABLE tenant_modules (
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  module_key   text NOT NULL CHECK (module_key ~ '^[a-z][a-z0-9_]*$'),
  enabled      boolean NOT NULL,
  -- The module version that was enabled; upgrades per tenant are T6.8.
  version      text NOT NULL,
  -- Module-level settings (forms from the manifest are T6.9).
  settings     jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled_by   uuid,
  enabled_at   timestamptz,
  disabled_by  uuid,
  disabled_at  timestamptz,
  seeded_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, module_key)
);
ALTER TABLE tenant_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_modules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_modules
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON tenant_modules TO tessera;

-- Configuration objects seeded by a module carry its key, so the portal can hide them while the
-- module is disabled (R6.4). Objects the tenant creates itself have no module.
ALTER TABLE config_objects ADD COLUMN module_key text;
CREATE INDEX config_objects_tenant_module_idx ON config_objects (tenant_id, module_key)
  WHERE module_key IS NOT NULL;

-- `modules.manage` is a new core permission held by Tenant Admin (R6.5). New tenants receive it
-- from provisionTenant, which grants Tenant Admin every core permission; existing tenants receive
-- it here. The migration role is the superuser, so this one statement sees every tenant's roles.
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT r.tenant_id, r.id, 'modules.manage'
FROM roles r
WHERE r.is_system AND r.name = 'Tenant Admin'
ON CONFLICT DO NOTHING;
