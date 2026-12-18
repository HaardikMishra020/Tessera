-- 0005 Ingestion tables and typed records (Spec 01, T1.7 and T1.8; R1.18, R1.19, R1.20, R1.21)
-- data_sources and connector_runs are the minimum the CSV upload needs; source_streams,
-- schedules and monitoring arrive with Spec 02 and extend these tables rather than replace them.

CREATE TABLE data_sources (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connector_type  text NOT NULL,
  name            text NOT NULL,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,
  schedule        jsonb,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX data_sources_tenant_idx ON data_sources (tenant_id);

CREATE TABLE connector_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_id     uuid NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  trigger       text NOT NULL CHECK (trigger IN ('schedule', 'manual', 'event', 'upload', 'replay')),
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  fetched       integer NOT NULL DEFAULT 0,
  written       integer NOT NULL DEFAULT 0,
  merged        integer NOT NULL DEFAULT 0,
  rejected      integer NOT NULL DEFAULT 0,
  error         text,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX connector_runs_tenant_idx ON connector_runs (tenant_id);
CREATE INDEX connector_runs_source_idx ON connector_runs (source_id, started_at DESC);

-- Immutable. A parser bug is fixed by replaying these, never by editing them.
CREATE TABLE raw_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Arrival order within a source, so parsers see rows in file order and merges are deterministic.
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_id     uuid NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  run_id        uuid NOT NULL REFERENCES connector_runs(id) ON DELETE CASCADE,
  external_id   text,
  content_hash  text NOT NULL,
  payload       jsonb,
  storage_key   text,
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, content_hash)
);
CREATE INDEX raw_records_tenant_idx ON raw_records (tenant_id);
CREATE INDEX raw_records_run_idx ON raw_records (run_id);

CREATE TABLE parsers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('mapping', 'ai', 'code')),
  entity_type_id  uuid NOT NULL REFERENCES entity_types(id) ON DELETE CASCADE,
  source_id       uuid REFERENCES data_sources(id) ON DELETE SET NULL,
  definition      jsonb NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX parsers_tenant_idx ON parsers (tenant_id);
CREATE INDEX parsers_source_idx ON parsers (source_id);

-- Typed records: one JSONB document per record, partitioned by tenant (R1.18). New tenants get
-- their own partition through app.ensure_records_partition(); anything else lands in the default.
CREATE TABLE records (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity_type_id    uuid NOT NULL REFERENCES entity_types(id) ON DELETE CASCADE,
  data              jsonb NOT NULL,
  natural_key_hash  text NOT NULL,
  raw_record_id     uuid REFERENCES raw_records(id) ON DELETE SET NULL,
  parser_id         uuid REFERENCES parsers(id) ON DELETE SET NULL,
  confidence        real NOT NULL DEFAULT 1,
  valid_from        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, entity_type_id, natural_key_hash)
) PARTITION BY LIST (tenant_id);
CREATE TABLE records_default PARTITION OF records DEFAULT;
CREATE INDEX records_entity_type_idx ON records (tenant_id, entity_type_id);
CREATE INDEX records_valid_from_idx ON records (tenant_id, entity_type_id, valid_from);

CREATE OR REPLACE FUNCTION app.ensure_records_partition(p_tenant_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  part text := 'records_' || replace(p_tenant_id::text, '-', '');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = part) THEN
    EXECUTE format('CREATE TABLE %I PARTITION OF records FOR VALUES IN (%L)', part, p_tenant_id);
  END IF;
END $$;

-- Lineage: every raw record that contributed to a typed record (R1.19).
CREATE TABLE record_sources (
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  record_id       uuid NOT NULL,
  raw_record_id   uuid NOT NULL REFERENCES raw_records(id) ON DELETE CASCADE,
  parser_id       uuid REFERENCES parsers(id) ON DELETE SET NULL,
  at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, record_id, raw_record_id)
);
CREATE INDEX record_sources_raw_idx ON record_sources (raw_record_id);

-- Candidates that failed validation (R1.20). Visible in monitoring; cleared by a successful replay.
CREATE TABLE rejected_records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  raw_record_id   uuid REFERENCES raw_records(id) ON DELETE CASCADE,
  parser_id       uuid REFERENCES parsers(id) ON DELETE SET NULL,
  entity_type_id  uuid REFERENCES entity_types(id) ON DELETE CASCADE,
  run_id          uuid REFERENCES connector_runs(id) ON DELETE SET NULL,
  candidate       jsonb,
  errors          jsonb NOT NULL,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rejected_records_tenant_idx ON rejected_records (tenant_id, at DESC);
CREATE INDEX rejected_records_run_idx ON rejected_records (run_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['data_sources', 'connector_runs', 'raw_records', 'parsers', 'records', 'record_sources', 'rejected_records'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON data_sources, connector_runs, parsers, records, record_sources, rejected_records TO tessera;
-- Raw records are immutable: insert and read only.
GRANT SELECT, INSERT ON raw_records TO tessera;
GRANT EXECUTE ON FUNCTION app.ensure_records_partition(uuid) TO tessera;
