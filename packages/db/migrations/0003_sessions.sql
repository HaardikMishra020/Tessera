-- 0003 Sessions (Spec 01, T1.4; R1.11)
-- Opaque session tokens are stored hashed. Tenant sessions are tenant-scoped: the API resolves the
-- tenant from the request host first, opens a scope, then looks the token up inside it, so a token
-- issued on one tenant's host is invisible on another's (R1.7, tenant binding).

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_tenant_idx ON sessions (tenant_id);
CREATE INDEX sessions_user_idx ON sessions (user_id);
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sessions
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO tessera;

-- Platform administrators have no tenant; their sessions record which tenant they act on.
CREATE TABLE platform_sessions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id          uuid NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
  token_hash        text NOT NULL UNIQUE,
  acting_tenant_id  uuid REFERENCES tenants(id) ON DELETE SET NULL,
  expires_at        timestamptz NOT NULL,
  revoked_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON platform_sessions TO tessera;
-- The API creates users and platform admins through the seed and the admin console.
GRANT INSERT, UPDATE ON tenants, tenant_routing TO tessera;
GRANT INSERT, UPDATE ON platform_admins TO tessera;
