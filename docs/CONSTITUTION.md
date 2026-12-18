# Tessera engineering constitution

These rules do not change from task to task. A change to this file needs an ADR and a reviewer who is not the author. Where a rule can be enforced by a tool (lint, type check, test, schema), the tool is the rule and this document is its explanation.

## 1. Architectural principles

1. **No domain nouns in the core.** Platform code knows entity types, fields, metrics, pages and modules. It never knows what a sale, vendor or order is. Business concepts live in tenant configuration or in a module under `modules/`.
2. **Tenant is a first-class dimension everywhere.** Every row, job, cache key, storage path and log line carries a tenant id. The database enforces isolation through row-level security; application code never relies on remembering a filter.
3. **Raw data is immutable and is the source of truth.** Every downstream store can be rebuilt by replaying raw records through the current parsers.
4. **Configuration is data, versioned, with draft and published states.** Entity schemas, parsers, metrics, pages, menus and permissions are rows validated by shared schemas, never code.
5. **Analytics speaks only to the semantic layer.** One query engine serves dashboards, reports, exports and future natural-language querying. No widget or page holds SQL.
6. **Connectors, parsers and widgets are plug-ins behind stable interfaces.** Adding one never changes the engine that runs it.
7. **Modules extend; they do not fork.** A customer need becomes configuration first, a module second, and never a separate codebase.
8. **AI generates configuration, never production code.** Its output passes the same schemas, preview and approval as a human change.
9. **Every store sits behind an interface with a migration path.** Postgres is the first implementation, not the only one.
10. **Build the generic against the concrete.** An abstraction is stable only after two real tenants have used it.

## 2. Repository rules

- pnpm workspaces with Turborepo. Each package has one responsibility named in its README.
- Dependency direction is one way: `apps` depend on `modules` and `packages`; `modules` depend on `packages`; `packages` depend only on other `packages` lower in the list in `CLAUDE.md`. A module never imports another module. Enforced by dependency-cruiser in `pnpm lint`.
- A business noun found in `packages/` or `apps/` fails lint. The deny-list lives in `tooling/lint/domain-nouns.json` and grows as pilot tenants are onboarded.
- No new top-level package, external service, store or framework without an ADR in `docs/adr/`.
- Secrets never enter the repository. `.env.example` lists every variable with a safe local default.

## 3. TypeScript standards

- `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. No `any`; use `unknown` and narrow. No non-null assertions outside tests.
- Types are derived from Zod schemas (`z.infer`) wherever a schema exists. Never hand-write a type that duplicates a schema.
- Errors are typed results or thrown domain errors from `packages/core`. Never throw strings. Never swallow an error without logging it with the tenant id and a correlation id.
- Functions that touch the database take a `TenantContext` as their first argument. A function without one must not query tenant-scoped tables.
- Dates are stored and transported as ISO 8601 UTC strings; converted to the tenant's timezone only in presentation.
- Money is `{ amount: string (decimal), currency: string (ISO 4217) }`. Never a JavaScript number.
- Prefer small pure functions. Side effects live at the edges: controllers, processors, repositories.

## 4. Backend rules (NestJS)

- One Nest module per platform area or per Tessera module. Controllers are thin; business logic lives in services; persistence lives in repositories.
- Controllers are active only in the API process; queue processors only in the worker. Both are declared in the same Nest module.
- Every request handler runs inside `TenantScope.run(ctx, …)`, which opens the transaction and sets the row-level security session variable. Tests assert that a handler without it fails.
- Long-running work (anything that may exceed one second or call an external system) is a BullMQ job, never an HTTP request body of work.
- Domain events are emitted through `packages/core` events and written to the outbox in the same transaction as the change they describe.
- Public API routes are versioned under `/api/v1`. Breaking changes mean a new version, not an edit.

## 5. Frontend rules (Next.js)

- The portal and the admin console are one application. Admin routes are gated by role, never by a separate deployment.
- Tenant resolution happens in middleware from the host name and is passed as a signed claim. Client code never sends a tenant id.
- Pages render from configuration through the widget registry. No tenant-specific component, route or branch in `apps/web`.
- Widgets receive data from the semantic query API and their options object only. A widget that fetches anything else fails review.
- Shared components live in `packages/ui`. Styling follows the design tokens there; no ad hoc colours.

## 6. Database rules

- Every tenant-scoped table has `tenant_id uuid not null` and a row-level security policy created in the same migration. A migration adding such a table without a policy fails the migration test.
- The application role cannot bypass row-level security. Only the migration role can, and it is never used at runtime.
- Migrations are plain SQL managed by Drizzle, forward only, and never edited after merge. Data backfills are separate migrations.
- Indexes: every tenant-scoped table is indexed on `tenant_id` first. The `records` table is partitioned by `tenant_id`.
- JSONB fields are validated by the owning Zod schema before write. The database stores; the schema decides.
- No cross-tenant query exists in application code. Platform-wide reporting uses the maintenance role from an offline job.

## 7. Connector, parser and widget contracts

- A connector implements `testConnection`, `discoverStreams`, `fetch(stream, checkpoint)`, optional `describeSchema` and `handleEvent`, and exports a Zod schema for its configuration. Nothing else about it is known to the engine.
- A parser is a mapping document, an AI extraction definition or a registered code parser. All three return candidate records in the shared shape with a confidence and the raw record id.
- Raw writes are idempotent by `(stream_id, content_hash)`. Typed writes deduplicate by natural key hash and merge lineage.
- A widget type registers a React component, a Zod options schema and the semantic query shape it needs. The page builder renders its options form from the schema.

## 8. Security

- Credentials for data sources are encrypted at rest with a per-tenant data key wrapped by the platform master key. They are decrypted only in the worker, only for the duration of a run, and never logged.
- All configuration changes, publishes, credential updates, user and role changes and exports are written to the audit log.
- Rate limits and job concurrency are applied per tenant.
- Model prompts never include credentials or another tenant's data. Prompts and outputs are stored with the resulting configuration version.
- Dependencies are pinned and audited in continuous integration. A high-severity advisory blocks merge.

## 9. Testing

- Unit tests with Vitest beside the code. Integration tests use Testcontainers for Postgres and Redis; no mocking of the database in integration tests.
- Required with every change:
  - New or changed table: a cross-tenant isolation test that proves tenant A cannot read or write tenant B's rows through the application role.
  - New or changed parser or transform: a replay test from fixture raw records to expected typed records.
  - New or changed semantic feature: a compiler test asserting the generated SQL and a result test against seeded data.
  - New or changed widget or page config: a schema test with a valid and an invalid example.
  - New API route: a permission test showing a user without the permission is refused.
- End-to-end tests with Playwright cover each increment's gate scenario and run on every pull request.
- Coverage is not a target. Missing one of the required tests above is a blocking review comment.

## 10. Observability

- Structured JSON logs with `tenant_id`, `correlation_id`, `module`, and never customer data.
- OpenTelemetry traces across web, API, worker and database calls. Every job span carries the source id and run id.
- Every connector run records fetched, written and rejected counts and its duration; these feed the monitoring screens.

## 11. Git and review

- Conventional Commits. The body names the spec task (`Task: T1.4`) and the ADR if one was added.
- Small pull requests: one task, or one coherent part of a task. The PR template checklist is the definition of done below.
- A pull request that touches `packages/schemas`, `packages/db` migrations or `docs/CONSTITUTION.md` needs a second reviewer.
- No force pushes to `main`. No merging with failing checks. No skipping hooks.

## 12. Definition of done

A task is done when all of the following are true:

- [ ] The behaviour in the spec's requirements is implemented, and no unrequested behaviour was added.
- [ ] The required tests from section 9 exist and pass locally and in continuous integration.
- [ ] `pnpm lint`, `pnpm typecheck` and `pnpm test` pass with no new warnings.
- [ ] Row-level security, tenant scoping and permission checks apply to every new table, route and job.
- [ ] New configuration shapes have a Zod schema in `packages/schemas` and an example in the spec.
- [ ] Documentation that the change affects is updated: the spec, `docs/ARCHITECTURE.md` if the design moved, an ADR if a decision was made, `docs/GLOSSARY.md` if a term was introduced.
- [ ] `PROGRESS.md` has the task ticked and a dated log line.
- [ ] A reviewer has approved. Gates are ticked only by a person who has seen the gate evidence.
