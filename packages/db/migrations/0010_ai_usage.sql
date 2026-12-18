-- 0010 AI usage (Spec 03, T3.1; R3.5, R3.6; ADR 0010)
-- One row per AiGateway.run call: who (tenant), what for (purpose), which provider and model
-- answered, tokens summed over the call's attempts (the validation retry included), cost in USD
-- from the configured price table (NULL when the model is not priced: unknown, never zero),
-- duration, outcome and a short secret-free detail (refusal category, first schema problem, error).
-- Month-to-date totals per tenant are read from here before each call to enforce the limit.
-- run_id names the connector run a call served; it is not a foreign key so that usage history
-- outlives a deleted source and its runs (usage is a billing record).
-- The application role may insert and read, never rewrite.

CREATE TABLE ai_usage (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  purpose             text NOT NULL
    CHECK (purpose IN ('extract_records', 'generate_config', 'suggest_mapping')),
  provider            text NOT NULL CHECK (provider IN ('anthropic', 'groq', 'fake')),
  model               text NOT NULL,
  input_tokens        integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens       integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens   integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens  integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_usd            numeric(12, 6),
  duration_ms         integer NOT NULL CHECK (duration_ms >= 0),
  attempts            smallint NOT NULL DEFAULT 1 CHECK (attempts >= 0),
  outcome             text NOT NULL
    CHECK (outcome IN ('ok', 'invalid_output', 'refused', 'limit_exceeded', 'error')),
  detail              text,
  run_id              uuid,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_tenant_created_idx ON ai_usage (tenant_id, created_at DESC);
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_usage
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT ON ai_usage TO tessera;
