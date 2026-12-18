-- 0004 Entity types (Spec 01, T1.6; R1.15)
-- The validated definition (fields, natural key, time field, read permission) is one JSONB document
-- checked by @tessera/schemas entityTypeSchema. key and name are copied out for lookups and listing.

CREATE TABLE entity_types (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key         text NOT NULL,
  name        text NOT NULL,
  archetype   text,
  definition  jsonb NOT NULL,
  version     integer NOT NULL DEFAULT 1,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key)
);
CREATE INDEX entity_types_tenant_idx ON entity_types (tenant_id);
ALTER TABLE entity_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE entity_types FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entity_types
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON entity_types TO tessera;
