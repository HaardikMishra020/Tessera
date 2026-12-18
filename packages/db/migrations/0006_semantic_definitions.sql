-- 0006 Semantic definitions (Spec 01, T1.10; R1.25)
-- Dimensions and metrics are configuration documents validated by @tessera/schemas
-- (dimensionSchema, metricSchema). Relations are not stored: they follow from reference fields.
-- key is copied out of the document for lookups; entity_type_id is null for formula metrics.

CREATE TABLE semantic_definitions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('dimension', 'metric')),
  key             text NOT NULL,
  entity_type_id  uuid REFERENCES entity_types(id) ON DELETE CASCADE,
  definition      jsonb NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, key)
);
CREATE INDEX semantic_definitions_tenant_idx ON semantic_definitions (tenant_id, kind);
ALTER TABLE semantic_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE semantic_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON semantic_definitions
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON semantic_definitions TO tessera;
