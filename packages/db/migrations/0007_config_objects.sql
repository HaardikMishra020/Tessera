-- 0007 Configuration objects (Spec 01, T1.12; R1.30, R1.32)
-- Pages, menus and filter sets are configuration objects validated by @tessera/schemas
-- (configObjectSchema). Each row holds the current draft and, once published, the published
-- document. draft_version is the object's monotonically increasing version counter: a draft save
-- bumps it, a publish copies draft_version into published_version, a rollback creates a new version
-- whose document is copied from an older one. Every version is recorded in config_object_versions
-- with its author and time, which is the version history the admin console shows.

CREATE TABLE config_objects (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('page', 'menu', 'filter_set')),
  key                text NOT NULL,
  name               text NOT NULL,
  draft              jsonb NOT NULL,
  draft_version      integer NOT NULL DEFAULT 1,
  published          jsonb,
  published_version  integer,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, key),
  -- Target of the composite foreign key below, which keeps history rows inside their object's tenant.
  UNIQUE (tenant_id, id),
  CHECK ((published IS NULL) = (published_version IS NULL))
);
CREATE INDEX config_objects_tenant_idx ON config_objects (tenant_id, kind);
ALTER TABLE config_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE config_objects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON config_objects
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON config_objects TO tessera;

-- One row per event in an object's life: a draft save ('draft'), a publish ('published', same
-- version number as the draft it promoted) or a rollback ('rolled_back', a new version whose
-- document was copied from source_version). The application role may not rewrite history.
-- The foreign key includes tenant_id because referential checks bypass row-level security: a row
-- can only ever point at an object of its own tenant.
CREATE TABLE config_object_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  object_id       uuid NOT NULL,
  version         integer NOT NULL,
  state           text NOT NULL CHECK (state IN ('draft', 'published', 'rolled_back')),
  document        jsonb NOT NULL,
  source_version  integer,
  actor_type      text NOT NULL CHECK (actor_type IN ('user', 'platform_admin', 'system', 'ai')),
  actor_id        uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_id, version, state),
  FOREIGN KEY (tenant_id, object_id) REFERENCES config_objects (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX config_object_versions_tenant_object_idx
  ON config_object_versions (tenant_id, object_id, version);
ALTER TABLE config_object_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE config_object_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON config_object_versions
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT ON config_object_versions TO tessera;
