-- 0001 Tenancy and identity (Spec 01, T1.2)
-- Conventions (docs/CONSTITUTION.md section 6):
--   * every tenant-scoped table has tenant_id uuid not null and a row-level security policy in this same file;
--   * policies compare against app.current_tenant_id(), which raises when no tenant scope is set;
--   * the application role "tessera" gets table privileges here and is never granted BYPASSRLS.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Raises when called outside a tenant scope, so an unscoped query fails loudly instead of returning nothing.
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  v := current_setting('app.tenant_id', true);
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION 'tenant scope not set: wrap the query in tenantScope()' USING ERRCODE = 'P0001';
  END IF;
  RETURN v::uuid;
END $$;

-- ---------------------------------------------------------------- platform-level tables (no tenant_id)

CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'),
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  settings    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Where each tenant's data lives. All rows point at the shared database in the MVP (ADR 0002).
CREATE TABLE tenant_routing (
  tenant_id   uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  target      text NOT NULL DEFAULT 'shared',
  schema_name text NOT NULL DEFAULT 'public',
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_admins (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE,
  password_hash  text NOT NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- tenant-scoped tables

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email          text NOT NULL,
  password_hash  text,
  status         text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);
CREATE INDEX users_tenant_idx ON users (tenant_id);

CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL,
  is_system   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE INDEX roles_tenant_idx ON roles (tenant_id);

CREATE TABLE role_permissions (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role_id     uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission  text NOT NULL,
  PRIMARY KEY (role_id, permission)
);
CREATE INDEX role_permissions_tenant_idx ON role_permissions (tenant_id);

CREATE TABLE user_roles (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id     uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX user_roles_tenant_idx ON user_roles (tenant_id);

-- Append-only. The application role may insert and read, never update or delete.
CREATE TABLE audit_log (
  id           bigserial PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_type   text NOT NULL CHECK (actor_type IN ('user', 'platform_admin', 'system', 'ai')),
  actor_id     uuid,
  action       text NOT NULL,
  target_type  text NOT NULL,
  target_id    text,
  before       jsonb,
  after        jsonb,
  correlation_id text,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_tenant_at_idx ON audit_log (tenant_id, at DESC);

-- ---------------------------------------------------------------- row-level security

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'roles', 'role_permissions', 'user_roles', 'audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id())',
      t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- privileges for the application role

GRANT USAGE ON SCHEMA app TO tessera;
GRANT EXECUTE ON FUNCTION app.current_tenant_id() TO tessera;
GRANT SELECT ON tenants, tenant_routing TO tessera;
GRANT SELECT ON platform_admins TO tessera;
GRANT SELECT, INSERT, UPDATE, DELETE ON users, roles, role_permissions, user_roles TO tessera;
GRANT SELECT, INSERT ON audit_log TO tessera;
GRANT USAGE, SELECT ON SEQUENCE audit_log_id_seq TO tessera;
