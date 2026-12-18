-- 0013 AI configuration proposals (Spec 06, T6.4; R6.9 to R6.13, R6.18; ADR 0006)
-- One row per generation request: what kind of configuration was asked for, the administrator's
-- instruction, a summary of the context the platform assembled (never the samples themselves),
-- the model's proposal, the validation result and the status. Nothing here is live configuration:
-- an approved proposal becomes drafts through the normal services (T6.5), which record the objects
-- they created in created_objects.
--
-- status: proposed (valid, waiting for review), invalid (validation failed after the one automatic
-- retry; the errors are in validation), failed (the gateway produced no output: limit, refusal or
-- provider error; error_code says which), approved, rejected (T6.5, with reviewed_by and reason).
-- source_id and entity_type name the source and target of a mapping proposal; source_id is not a
-- foreign key so the proposal stays readable for audit after its source is deleted.
-- usage_id links the ai_usage row the request caused. The gateway records that row with
-- run_id = this row's id, which is how the service finds it.

CREATE TABLE ai_generations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind             text NOT NULL
    CHECK (kind IN ('mapping', 'entity_type', 'metric', 'dimension', 'page', 'auto')),
  purpose          text NOT NULL CHECK (purpose IN ('generate_config', 'suggest_mapping')),
  instruction      text NOT NULL CHECK (char_length(instruction) <= 4000),
  source_id        uuid,
  entity_type      text,
  context_summary  jsonb NOT NULL DEFAULT '{}'::jsonb,
  output           jsonb,
  validation       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL
    CHECK (status IN ('proposed', 'invalid', 'failed', 'approved', 'rejected')),
  error_code       text,
  provider         text CHECK (provider IN ('anthropic', 'groq', 'fake')),
  model            text,
  attempts         smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  usage_id         uuid REFERENCES ai_usage(id) ON DELETE SET NULL,
  requested_by     uuid,
  requester_type   text NOT NULL
    CHECK (requester_type IN ('user', 'platform_admin', 'system', 'ai')),
  reviewed_by      uuid,
  reviewed_at      timestamptz,
  reason           text,
  created_objects  jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'mapping') = (source_id IS NOT NULL))
);
CREATE INDEX ai_generations_tenant_created_idx ON ai_generations (tenant_id, created_at DESC);
CREATE INDEX ai_generations_tenant_status_idx ON ai_generations (tenant_id, status);
ALTER TABLE ai_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_generations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_generations
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
-- UPDATE is for the approval queue (T6.5): status, review, edits and created objects. No DELETE:
-- proposals stay readable for audit (R6.17).
GRANT SELECT, INSERT, UPDATE ON ai_generations TO tessera;

-- `ai.generate` is a new core permission held by Tenant Admin (R6.9). New tenants receive it from
-- provisionTenant, which grants Tenant Admin every core permission; existing tenants receive it
-- here. The migration role is the superuser, so this one statement sees every tenant's roles.
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT r.tenant_id, r.id, 'ai.generate'
FROM roles r
WHERE r.is_system AND r.name = 'Tenant Admin'
ON CONFLICT DO NOTHING;
