-- 0011 Review queue (Spec 03, T3.4; R3.19 to R3.22)
-- One row per candidate record an AI parser held back instead of writing (R3.16, R3.8b): below the
-- parser's confidence threshold, read from a document with pages the provider could not see, or
-- failing validation or reference resolution. values are the candidate's field values as the
-- model gave them, before normalisation (money as {amount, currency}, references as natural-key
-- text); approving sends them, or a reviewer's correction, through the shared write pipeline.
-- evidence is [{field, page, text}]; page is the first page the evidence cites (for the
-- side-by-side view); errors is [{field, message}] for reason 'invalid'.
--
-- One item per candidate of one extraction: (raw record, parser, parser version, index in the
-- extraction). A replay with the same parser version reuses the stored extraction (R3.18) and holds
-- the same candidates again; the unique key makes that a no-op whatever the item's status, so a
-- decision once made stands for that extraction. A new parser version extracts afresh and queues
-- its own items.
--
-- This file was numbered before 0012 and 0014 but merged after them; the runner applies every
-- unapplied file in name order, so databases that already have 0012 and 0014 apply it next. It
-- depends only on tables from 0001 to 0010.

CREATE TABLE review_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_id       uuid NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  -- The run that first held the candidate.
  run_id          uuid REFERENCES connector_runs(id) ON DELETE SET NULL,
  raw_record_id   uuid NOT NULL REFERENCES raw_records(id) ON DELETE CASCADE,
  entity_type_id  uuid NOT NULL REFERENCES entity_types(id) ON DELETE CASCADE,
  parser_id       uuid REFERENCES parsers(id) ON DELETE SET NULL,
  parser_version  integer NOT NULL,
  -- Position of the candidate in the extraction's records, stable across replays.
  candidate_index integer NOT NULL CHECK (candidate_index >= 0),
  "values"        jsonb NOT NULL,
  confidence      real NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  evidence        jsonb NOT NULL DEFAULT '[]'::jsonb,
  page            integer CHECK (page IS NULL OR page >= 1),
  reason          text NOT NULL CHECK (reason IN ('below_threshold', 'unreadable_pages', 'invalid')),
  reason_text     text NOT NULL,
  errors          jsonb NOT NULL DEFAULT '[]'::jsonb,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  -- The user who approved or rejected the item, and when; the reviewer's reason on a rejection.
  decided_by      uuid,
  decided_at      timestamptz,
  decision_reason text,
  -- The typed record an approval wrote or merged into. records is partitioned by tenant, so this
  -- is not a foreign key (as record_sources.record_id).
  record_id       uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK (status <> 'approved' OR record_id IS NOT NULL)
);
CREATE UNIQUE INDEX review_items_candidate_key
  ON review_items (tenant_id, raw_record_id, parser_id, parser_version, candidate_index) NULLS NOT DISTINCT;
CREATE INDEX review_items_tenant_status_idx ON review_items (tenant_id, status, created_at DESC);
CREATE INDEX review_items_source_idx ON review_items (tenant_id, source_id, status);
ALTER TABLE review_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON review_items
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
-- Items are decided, never deleted by the application.
GRANT SELECT, INSERT, UPDATE ON review_items TO tessera;

-- `records.review` is a new core permission held by Tenant Admin and Editor (R3.20). New tenants
-- receive it from provisionTenant; existing tenants receive it here. The migration role is the
-- superuser, so this one statement sees every tenant's roles.
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT r.tenant_id, r.id, 'records.review'
FROM roles r
WHERE r.is_system AND r.name IN ('Tenant Admin', 'Editor')
ON CONFLICT DO NOTHING;
