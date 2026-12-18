# Tessera: agent instructions

Tessera is a generic, configurable, multi-tenant data intelligence platform. It ingests data from many sources through connectors, normalises it into tenant-defined entity types, and serves dashboards, reports and business applications to each customer on their own subdomain. The platform core contains **no domain concepts**: "sale", "vendor" and "order" exist only as tenant configuration.

This file is the entry point for any coding agent. Keep it short; it points to the documents that hold the detail.

## Start of every session

1. Read `PROGRESS.md`. It says which increment is active, which task is next, and what is blocked.
2. Read the active increment's spec in `docs/specs/`. Work only on tasks listed there, in order, unless `PROGRESS.md` says otherwise.
3. Read the sections of `docs/ARCHITECTURE.md` and `docs/CONSTITUTION.md` that the task touches. Do not re-derive decisions that `docs/adr/` already records.

## Document map

| Document                    | Holds                                                            | Read when                                 |
| --------------------------- | ---------------------------------------------------------------- | ----------------------------------------- |
| `PROGRESS.md`               | Current increment, task checklists, gates, open questions, log   | Every session, first                      |
| `docs/specs/<nn>-<name>.md` | Requirements, design and ordered tasks for one increment         | Before any task in that increment         |
| `docs/ARCHITECTURE.md`      | System design, data model, stack, repository layout, build order | Before touching a new area                |
| `docs/CONSTITUTION.md`      | Non-negotiable principles, coding standards, definition of done  | Before writing code; before opening a PR  |
| `docs/adr/`                 | One file per decision with its reasoning                         | When tempted to choose differently        |
| `docs/GLOSSARY.md`          | The one name for each concept                                    | When naming anything                      |
| `docs/PRODUCT_VISION.md`    | The original product requirement                                 | For intent, not for implementation detail |
| `docs/specs/TEMPLATE.md`    | Format for a new increment or feature spec                       | Before starting an increment with no spec |

## Hard rules

These are enforced in review and, where possible, by lint and tests. The full list with reasons is in `docs/CONSTITUTION.md`.

- No business nouns in core packages or in `apps/`. Entity types, fields, metrics and pages are data; the code knows only their kinds.
- Every tenant-scoped table has `tenant_id` and a row-level security policy created in the same migration. Application code never bypasses it: every tenant-scoped query runs inside `tenantScope()` from `@tessera/db`, and every new table gets an isolation test built on `startTestDatabase()` from `@tessera/db/testing`.
- Raw records are immutable. Fix a parser and replay; never edit a raw or typed record by hand.
- Widgets and pages never hold SQL. All data access from the UI goes through the semantic query API.
- Configuration objects are validated by the Zod schemas in `packages/schemas`. No parallel validation elsewhere.
- AI output is configuration, validated by those same schemas, and never published without an approval step.
- Modules extend through the manifest contract. No module imports another module. Cross-module needs go through `EventBus` events from `@tessera/core`, published inside the producer's transaction.
- Every permission check uses `PermissionRegistry.require(ctx, key)` with a key registered at startup; every state change writes an audit row through `AuditWriter` in the same transaction.
- Every store is used through its repository or dialect interface, never through a direct client in feature code.

## Working on a task

1. Pick the next unchecked task in the active spec. If the task is unclear, write the missing requirement or design note into the spec first, mark it `(agent-added)`, and continue.
2. Write or update tests with the change. New tables get a cross-tenant isolation test. New parsers get a replay test. New semantic features get a compiler test with the expected SQL.
3. Run the checks listed below before considering the task done.
4. Update `PROGRESS.md`: tick the task, add a one-line log entry with the date, and record any new open question or decision.
5. Never tick a gate. A gate is ticked by a person after seeing the evidence described in the spec.
6. If blocked, write the blocker under "Open questions" in `PROGRESS.md` with what you tried, then move to the next unblocked task.

## Stack and commands

Stack: TypeScript throughout. Next.js (App Router) for web, NestJS for API and worker, PostgreSQL 16 with Drizzle ORM, BullMQ on Redis, S3-compatible object storage, Zod for all configuration schemas, pnpm workspaces with Turborepo. Details and reasons: `docs/ARCHITECTURE.md`, "Technology stack and repository layout".

These commands are the contract and must keep working (`db:migrate` and `db:seed` are placeholders until task T1.2):

```
pnpm install            # install all workspaces
pnpm dev                # web, api and worker with local Postgres, Redis and MinIO from docker compose
pnpm test               # unit and integration tests (Vitest, Testcontainers)
pnpm test:e2e           # Playwright end-to-end tests
pnpm lint               # ESLint including module-boundary rules
pnpm typecheck          # tsc across all workspaces
pnpm db:migrate         # apply packages/db/migrations to the local database (needs .env)
pnpm db:seed            # platform admin plus two sample tenants
```

## Repository layout

```
apps/web        Next.js portal and admin console
apps/api        NestJS HTTP entry point
apps/worker     NestJS worker entry point (same modules, processors only)
packages/schemas        Zod schemas for every configuration object
packages/semantic       Semantic model, query compiler, dialects
packages/connector-sdk  Connector interface and raw record types
packages/parser-sdk     Parser interface and transform library
packages/widgets        Widget registry and core widgets
packages/ui             Shared design system components
packages/db             Drizzle schema, migrations, RLS policies, tenant routing
packages/core           Tenant context, permissions, events, audit, AI gateway client
modules/platform-bi     Core BI module: archetypes, core widgets, core pages
modules/connector-*     One package per connector
modules/<customer>-*    Customer-specific modules
tooling/lint            no-domain-nouns rule, deny-list, boundary-rule fixtures
tooling/docker          Local Postgres role setup
e2e/                    Playwright tests; one per increment gate
docs/                   Everything this file points to
```

## Conventions in brief

- Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`, `test:`, `refactor:`) with the increment and task id in the body, for example `Task: T1.4`.
- One task per pull request where practical. The PR template checklist is the definition of done.
- Dates in documents are absolute (`2026-12-18`), never "today" or "next week".
- British spelling in documents and UI text (normalise, organisation). Code identifiers follow library conventions.
- Packages are consumed as TypeScript source through their `exports` field; there is no per-package build step. Apps compile them (Next.js via `transpilePackages`, API and worker via tsx and tsup).
- TypeScript stays on 5.x until NestJS supports decorator metadata on a newer major.
- NestJS constructor parameters always carry an explicit `@Inject(Token)`: tsx and tsup (esbuild) do not emit decorator metadata, so type-based injection resolves to `undefined` at runtime.

## Do not

- Do not add a new top-level package, a new store, a new external service or a new framework without an ADR.
- Do not create a per-customer application, route tree or database. Customer needs become configuration or a module.
- Do not store secrets in the repository. Local development uses `.env.example` as the template.
- Do not skip hooks, disable lint rules inline or widen a type to `any` to get a task through.
- Do not reorder or rewrite `PROGRESS.md` history. Append to the log.
