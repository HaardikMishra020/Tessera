# @tessera/db

The only package that talks to Postgres.

- `migrations/`: plain SQL, forward only, one file per change, applied in name order by `migrate()`. A tenant-scoped table and its row-level security policy are always created in the same file. Never edit an applied migration; the runner refuses a changed checksum.
- `src/schema/`: Drizzle table definitions that mirror the SQL for typed queries. The SQL is the source of truth.
- `tenantScope(db, ctx, fn)`: the mandatory wrapper for every tenant-scoped query. It opens a transaction and sets the transaction-local `app.tenant_id`; policies compare against `app.current_tenant_id()`, which raises when the setting is missing, so an unscoped query fails instead of silently returning nothing.
- `resolveTenantRoute`: the indirection that lets a tenant move to its own schema or database later (ADR 0002).
- `src/repositories/`: one class per table family; feature code never touches a table directly. `ConfigObjectRepository` (migration 0007) holds pages, menus and filter sets: `config_objects` carries the current `draft` and `published` documents with their version numbers (`draft_version` is the object's version counter), `config_object_versions` is the append-only history with state (`draft`, `published`, `rolled_back`), author and time. Documents are re-parsed with `configObjectSchema` on read.
- `seedDemo` (`src/demo-seed.ts`, `pnpm demo:seed`): the Spec 02 demo tenant built through the repositories, with the parse step injected by the caller because the worker owns it. `src/demo/documents.ts` holds the tenant's configuration as data; `src/demo/demo-source.ts` the `demo_source` stand-in schema, which is not platform data and not a migration.
- `@tessera/db/testing`: `startTestDatabase()` starts a disposable Postgres in Docker, migrates it and returns both the superuser and the application role. Every new tenant-scoped table gets an isolation test built on it.

Roles: `tessera` is the application role, created by `migrate()` with `NOBYPASSRLS`; the connection in `DATABASE_MAINTENANCE_URL` owns the schema and runs migrations.
