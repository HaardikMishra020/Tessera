# @tessera/core

Tenant context, permission registry, domain errors, audit writer interface and domain events with an outbox. Depends on nothing else in the repository; `@tessera/db` provides the Postgres implementations of `AuditWriter` and `OutboxStore`.

- `createTenantContext` / `systemContext`: who is acting on which tenant, with permissions and a correlation id. The first argument of every function that touches tenant data.
- `PermissionRegistry`: core and modules register `area.action` keys at startup; `require(ctx, key)` throws `ForbiddenError`; checking an unregistered key throws `InvariantError`. `CORE_PERMISSIONS` and `SYSTEM_ROLE_PERMISSIONS` seed the defaults.
- `AuditWriter`: append-only, written inside the same transaction as the change it records.
- `EventBus` + `OutboxStore`: `publish` appends to the outbox inside the producer's transaction; the worker's `drain` claims unpublished rows and dispatches them to subscribers, retrying failures on the next cycle. Modules subscribe to events instead of calling each other (ADR 0001).
