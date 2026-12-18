-- 0002 Event outbox (Spec 01, T1.3; ADR 0001)
-- Platform-level table keyed by tenant_id and deliberately WITHOUT row-level security: the worker
-- drains events for every tenant in one pass. Payloads carry only ids and counts, never record
-- data; subscribers open their own tenantScope() to act on an event. Listed as an exception in
-- packages/db/test/policy-coverage.test.ts.

CREATE TABLE event_outbox (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type            text NOT NULL,
  payload         jsonb NOT NULL,
  correlation_id  text NOT NULL,
  occurred_at     timestamptz NOT NULL,
  published_at    timestamptz,
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text
);
CREATE INDEX event_outbox_pending_idx ON event_outbox (occurred_at) WHERE published_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON event_outbox TO tessera;
