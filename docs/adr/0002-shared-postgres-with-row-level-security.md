# 0002. One shared Postgres database with row-level security

Status: Accepted, 2026-12-18

## Context

Initial data volume is small and no tenant currently has a contractual requirement for a dedicated database. Customer data must nonetheless be strictly isolated, and the architecture must allow a tenant to be moved to stronger isolation later without a redesign.

## Decision

All tenants share one PostgreSQL database. Every tenant-scoped table has a `tenant_id` column and a row-level security policy bound to a session variable set at the start of every request and job. The application role cannot bypass the policies. A tenant routing table maps each tenant to a connection; all rows point at the shared database today.

## Consequences

- Isolation is enforced by the database, not by remembering filters in application code.
- Cross-tenant isolation tests are mandatory for every new table.
- Moving a tenant to its own schema or database is a data copy plus a routing change, verified by replaying raw records.
- Platform-wide reporting across tenants requires the maintenance role and runs offline, never from the application.
