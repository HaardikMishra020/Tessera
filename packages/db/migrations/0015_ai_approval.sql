-- 0015 Approval of AI configuration proposals (Spec 06, T6.5; R6.14 to R6.17; ADR 0006)
-- An approved proposal becomes drafts through the services a human uses, acting as an AI actor on
-- behalf of the approver: every row it writes carries actor_type 'ai' and, as actor_id, the user
-- who approved it. A configuration version written by an approval also records the proposal it
-- came from in generation_id, so a page's history shows it was created by the assistant from that
-- proposal and approved by that user. Only an AI version names a proposal. generation_id is not a
-- foreign key: ai_generations rows are never deleted (R6.17), and the history must stay readable.
-- config_object_versions keeps its tenant_id column, forced row-level security and
-- tenant_isolation policy from 0007, so the new column is isolated with nothing to add.

ALTER TABLE config_object_versions ADD COLUMN generation_id uuid;
ALTER TABLE config_object_versions
  ADD CONSTRAINT config_object_versions_generation_ai_check
  CHECK (generation_id IS NULL OR actor_type = 'ai');

-- `ai.approve` is a new core permission held by Tenant Admin (R6.14). New tenants receive it from
-- provisionTenant, which grants Tenant Admin every core permission; existing tenants receive it
-- here. The migration role is the superuser, so this one statement sees every tenant's roles.
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT r.tenant_id, r.id, 'ai.approve'
FROM roles r
WHERE r.is_system AND r.name = 'Tenant Admin'
ON CONFLICT DO NOTHING;
