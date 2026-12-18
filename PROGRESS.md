# Tessera progress tracker

This file is the single place that says where the work stands. Agents read it first in every session and update it at the end of every task. People tick gates. Nothing here is ever rewritten; corrections are new log lines.

## Now

|                  |                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Active increment | 2: Structured ingestion and demo environment (`docs/specs/02-structured-ingestion.md`); Gate 1 awaits a person's review |
| Next task        | Demo track T2.1 to T2.11 in order (parallel agents where the spec allows); after-the-demo tasks T2.12 onwards follow    |
| Blocked          | Nothing                                                                                                                 |
| Last updated     | 2026-12-18                                                                                                              |

How to update this file: tick the task in the increment section below, add a line to the log with the date and the pull request, move "Next task" forward, and record any blocker under "Open questions". Do not tick a gate; a person does that after seeing the evidence named in the spec.

Legend: `[ ]` not started · `[~]` in progress (write the task id in "Now") · `[x]` done and merged · `[!]` blocked (explain under Open questions)

## Increments

| #   | Increment                                     | Spec                                    | Status                             | Gate |
| --- | --------------------------------------------- | --------------------------------------- | ---------------------------------- | ---- |
| 1   | Metadata core                                 | `docs/specs/01-metadata-core.md`        | 16 of 16 tasks, gate pending       | [ ]  |
| 2   | Structured ingestion and demo environment     | `docs/specs/02-structured-ingestion.md` | 1 of 19 tasks (demo track 1 of 11) | [ ]  |
| 3   | Unstructured ingestion and APIs               | not written                             | Pending                            | [ ]  |
| 4   | Dashboard and report builder                  | not written                             | Pending                            | [ ]  |
| 5   | Admin console and onboarding                  | not written                             | Pending                            | [ ]  |
| 6   | Customer module and AI-assisted configuration | not written                             | Pending                            | [ ]  |

Each increment's spec is written from `docs/specs/TEMPLATE.md` and approved by the product owner before its first task starts. The one-line scope of each pending increment is in `docs/ARCHITECTURE.md`, "MVP build order".

## Increment 1: Metadata core

Gate: a pilot tenant's dashboard renders from uploaded CSV through semantic queries only, and a second tenant cannot see any of it. Full scenario in the spec, section 2.

- [x] T1.1 Scaffold the monorepo, lint boundaries, CI, local environment
- [x] T1.2 `packages/db`: tenancy tables, row-level security, `tenantScope`, isolation test harness
- [x] T1.3 `packages/core`: tenant context, permissions, audit, events with outbox
- [x] T1.4 Auth, session with tenant claim, subdomain middleware, seed script
- [x] T1.5 `packages/schemas`: all configuration schemas with fixtures, JSON Schema generation
- [x] T1.6 Entity types, semantic field types, archetypes
- [x] T1.7 Records table and the write pipeline: validate, normalise, deduplicate, lineage
- [x] T1.8 CSV and XLSX upload to raw records
- [x] T1.9 Mapping parser, preview, replay
- [x] T1.10 Semantic model, query compiler, Postgres JSONB dialect
- [x] T1.11 Semantic query API, result metadata, Redis cache
- [x] T1.12 Configuration objects with draft and published versions; pages, menus, filter sets
- [x] T1.13 Widget registry and six core widgets; `modules/platform-bi` manifest
- [x] T1.14 Portal page renderer with filters and permission-aware menu
- [x] T1.15 Minimum admin console for the gate
- [x] T1.16 Gate run script and evidence
- [ ] **Gate 1 passed** (ticked by a person; evidence in `docs/specs/evidence/01/`)

## Increment 2: Structured ingestion and demo environment

Gate: on the demo environment the `demo` tenant has three live sources (Google Sheet by link or the REST stand-in, REST API, Postgres table) with schedules; "Run now" lands typed records with lineage and the Overview dashboard updates through semantic queries only; a schedule change takes effect without a restart; tenant B sees nothing. Full scenario in the spec, section 2. The demo track (T2.1 to T2.11) is built first; T2.12 onwards after the demo.

Demo track:

- [x] T2.1 Connector contract and registry, manifest `connectors`, core module loader (ADR 0009)
- [ ] T2.2 Secrets at rest (`SecretBox`, field encryption, masking)
- [ ] T2.3 Data sources: schemas, migration 0009, repository, API, parser per source
- [ ] T2.4 Worker: `connector.run` processor, scheduler reconciler, health, parse after fetch
- [ ] T2.5 Google Sheets link connector module
- [ ] T2.6 REST API connector module
- [ ] T2.7 Postgres connector module
- [ ] T2.8 Admin console sources screens
- [ ] T2.9 Mapping editor column table and portal shell polish
- [ ] T2.10 Demo environment: `pnpm demo`, demo seed, stand-in server, `docs/DEMO.md`
- [ ] T2.11 Gate 2 run script and evidence
- [ ] **Gate 2 passed** (ticked by a person; evidence in `docs/specs/evidence/02/`)

After the demo:

- [ ] T2.12 Per-tenant data keys wrapped by the master key, rotation
- [ ] T2.13 Database connector dialects: MySQL, SQL Server
- [ ] T2.14 Excel from a watched object-storage prefix
- [ ] T2.15 Run failure classification, backoff, health history, `sources.health_changed`
- [ ] T2.16 Schema drift detection against the mapping
- [ ] T2.17 Google Sheets incremental strategy via service account
- [ ] T2.18 Currency-aware money aggregation
- [ ] T2.19 Admin forms beyond the demo path

## Increment 3: Unstructured ingestion and APIs

Gate: PDF-extracted records and sheet records aggregate together in one report.

- [ ] Spec 03 written and approved
- [ ] **Gate 3 passed**

## Increment 4: Dashboard and report builder

Gate: an administrator builds and publishes a dashboard with no engineering help.

- [ ] Spec 04 written and approved
- [ ] **Gate 4 passed**

## Increment 5: Admin console and onboarding

Gate: a new tenant is onboarded end to end by configuration, with users, roles and menus.

- [ ] Spec 05 written and approved
- [ ] **Gate 5 passed**

## Increment 6: Customer module and AI-assisted configuration

Gate: a customer-specific page ships as a module without changes to the core. MVP complete.

- [ ] Spec 06 written and approved
- [ ] **Gate 6 passed**

## Open questions

Blockers and decisions waiting on a person. An agent adds a line with what it tried; a person answers in place and the agent moves the answer into the relevant spec or ADR.

- [ ] Pilot tenants: which two or three, and their first report each. Needed before T1.9. (Product owner)
- [ ] Default locale for parsing when a tenant has none. Proposed en-GB dates and dot decimal. Needed before T1.9. (Product owner)
- [ ] Hosting provider and region for the first shared environment. Needed before T1.16. (Product owner)
- [ ] Team size, so increment durations can be estimated after T1.4. (Product owner)
- [ ] Domain and trademark check for the name Tessera. (Product owner)

## Decisions made during the build

Decisions that did not need a full ADR. Anything that changes the architecture gets an ADR instead and is linked here.

| Date       | Decision                                                   | Where recorded                          |
| ---------- | ---------------------------------------------------------- | --------------------------------------- |
| 2026-12-18 | Project named Tessera                                      | `docs/ARCHITECTURE.md`, decisions table |
| 2026-12-18 | Google Sheets via pasted link, service account recommended | `docs/adr/0007`                         |

## Log

Newest first. One line per task completion, gate, spec approval or notable event: date, what, pull request or evidence link.

| Date       | Entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-18 | T1.16 done: `pnpm gate:01` (`e2e/gate-01.run.ts`) resets docker compose (`--keep-data` to skip), migrates, seeds and runs `e2e/gate-01.spec.ts` on one worker, which performs the whole Spec 01 gate through the admin screens and the portal and writes `docs/specs/evidence/01/` (11 screenshots at 1280x800, README.md, query-log.md with every widget query, its explained SQL and the SQL scan of `packages/widgets/src`, `modules/platform-bi/src` and `apps/web`: 94 files, no matches). Fresh run: 535 fixture rows → 520 raw records (15 verbatim duplicates collapsed), 512 written, 0 merged, 8 rejected (bad dates); 6 parties; tenant B gets 404/404/404 and 400 unknown_metric. Worker gained `GET /healthz` on `WORKER_PORT` so Playwright starts it; mapping preview now defaults to the latest upload run rather than a newer replay run; docker-compose project name pinned to `tessera`. e2e 32 passed, unit 371 passed. A person reviews the evidence and ticks the gate. |
| 2026-12-18 | Spec 02 written and approved for the demo track by the product owner: the goal for today is a demonstrable connectors → normalisation → dashboards flow at full code quality; remaining platform work is planned as after-the-demo tasks and later specs. ADR 0009 (modules loaded from configuration) recorded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-18 | T2.1 done: `ConnectorDefinition`, `FetchPage`, `ConnectorRegistry` in `@tessera/connector-sdk` (old `Connector` interface removed, unused); `ModuleManifest.connectors`; `loadModules`/`moduleNamesFromEnv` in `@tessera/core`; `TESSERA_MODULES`, `TESSERA_MASTER_KEY`, `DEMO_*` in `.env.example`. 5 tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-18 | T1.14 done: portal renders a published page per key from configuration (draft with `?preview=1` and banner), widgets on the 12-column grid bound to `POST /semantic/query`, one filter state from page filters and filter_bar widgets re-querying without reload and mirrored in the URL (`f.<dim>=a,b`, `d.<dim>=from..to`), menu filtered by the API, 403 shown as the API's refusal, dev-only `/widgets-gallery`. Fixed `executeCompiled` array binding that broke every `in` filter through the API. `e2e/portal.spec.ts` 7 passed in the agent's worktree; unit 355 there.                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2026-12-18 | T1.15 done: minimum admin console in `apps/web/app/admin` (platform sign-in, tenant list and creation, act-as selector; per-tenant sections for entity types, uploads with mapping preview and replay, semantic definitions, pages and menus with publish and rollback, users and roles, audit log) as JSON forms backed by `jsonSchemaOf` from `@tessera/schemas`; API routes `GET/POST /platform/tenants`, `GET/POST /users`, `PUT /users/:id/roles`, `GET /roles`, `GET /audit`; `provisionTenant` in `@tessera/db` shared by seed and API (migration 0008 makes `app.ensure_records_partition` SECURITY DEFINER); BullMQ job ids fixed (`:` rejected by BullMQ, found by e2e); `e2e/admin.spec.ts` walkthrough. 15 new tests; e2e 16 passed in the agent's worktree.                                                                                                                                                                                                                      |
| 2026-12-18 | T1.13 done: `@tessera/widgets` registry with six core widget types (kpi_card, table, bar_chart, line_chart, filter_bar, text_block), options schemas, query specs, examples, `WidgetGallery` and `formatValue`; React-free `@tessera/widgets/schemas` subpath wired into the config API as `WIDGET_OPTIONS_VALIDATOR` (options schema plus query spec per widget, R1.31); `ModuleManifest` in `@tessera/core`; `@tessera/platform-bi` manifest with four archetypes, six widget types and the default Viewer page. 94 widget and module tests plus 3 config API cases.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-18 | T1.12 done: `config_objects` and `config_object_versions` (migration 0007, RLS, composite tenant FK), `ConfigObjectRepository`, API module `config` with list/get/preview/save/publish/rollback/history/delete for pages, menus and filter sets, page permission gate and recursive menu visibility (R1.35), `WIDGET_OPTIONS_VALIDATOR` seam for T1.13; 18 new tests, 248 total passing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-18 | T1.11 done: POST /semantic/query cached in Redis per tenant under sha256(canonical query + model definition hash + write version of every entity type read); API record writes and worker parse/replay INCR the version after commit; worker now publishes records.written via the outbox; responses carry cache: hit/miss/bypass; TTL via SEMANTIC_CACHE_TTL_SECONDS (600). JSON Schema freshness check is now structural so Prettier layout cannot make it stale.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-12-18 | Environment: MinIO's own images are no longer pullable anonymously, so docker-compose uses `bitnamilegacy/minio` (same server, same S3 API); e2e global setup now starts Postgres, Redis and MinIO; Redis got a healthcheck so `--wait` is real. The `raw_records.seq` column was added to migration 0005 before any environment but a local seed database had it; local volumes were reset. e2e: 8 passed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-12-18 | T1.10 done: `semantic_definitions` table (dimensions and metrics as validated documents, RLS); model built from entity types plus stored definitions, relations derived from reference fields; definitions API (`GET/PUT/DELETE /semantic/definitions/{dimensions,metrics}/:key`, `GET /semantic/model`) that saves only if the whole model still builds; `POST /semantic/query` compiles with the Postgres JSONB dialect, checks `readPermission` per entity type, runs inside `tenantScope` through `executeCompiled`, returns column metadata (R1.28) and, with `?explain=true`, the SQL for gate evidence. 6 API tests on seeded rows incl. refused restricted type and cross-tenant emptiness.                                                                                                                                                                                                                                                                                           |
| 2026-12-18 | T1.9 done: transform library (trim, upper, lower, parse_date, parse_number, map_value, default, concat, split) with table-driven tests; `MappingParser` reporting transform failures per field so rejections list every problem; parsers API (GET/PUT `entity-types/:key/parser` with version check, POST `.../parser/preview` dry-run of the latest upload's first 50 rows, POST `uploads/:runId/replay`); worker registers the mapping parser and runs `records.replay` with a created/merged/rejected report; replay fixture test shows identical typed records and untouched raw records. 20 + 6 + 2 new tests.                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-12-18 | T1.8 done: `@tessera/connector-sdk` (Connector interface, canonical content hashing, CSV and XLSX parsing, S3 and in-memory object storage); `IngestionRepository`; uploads API (one upload source per entity type, a run per file, file in object storage, one raw record per distinct row, idempotent re-upload, `upload.parse` enqueued when a parser exists); BullMQ `ingestion` and `maintenance` queues; worker `upload.parse`/`records.replay` processor over the `Parser` interface and the `outbox.drain` repeatable job. 5 connector tests, 5 API tests, 4 worker tests; worker booted against compose Redis.                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-18 | T1.7 done: migration 0005 (`data_sources`, `connector_runs`, immutable `raw_records`, `parsers`, `records` partitioned by tenant with `app.ensure_records_partition()`, `record_sources` lineage, `rejected_records`; RLS on all); `writeCandidates` pipeline in `@tessera/parser-sdk` (validate, normalise, resolve references by natural key, in-batch merge, dry run) over a `RecordStore` interface; `PgRecordStore` with a single upsert statement; records API (list, rejected, direct write) with read-permission enforcement. 6 pipeline tests, 4 isolation tests, 5 API tests.                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-18 | T1.6 done: migration 0004 `entity_types` (RLS), `EntityTypeRepository`, API `entity-types` module (list, get, create from definition or archetype, optimistic update, archive; audit and `entity_types.changed` events; reference targets checked per tenant), `normaliseValue` and `parseDecimal` in `@tessera/parser-sdk` with 33 table-driven tests; 8 API tests; shared API test harness.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-18 | T1.5 done: `@tessera/schemas` with field, entity type, archetype (plus the four templates as data), mapping parser and transforms, metric, dimension, relation, semantic query, widget, page, menu, filter set and config object schemas; `SCHEMA_REGISTRY`; JSON Schema generation into `json/` with a staleness check in `pnpm lint`. 28 fixture tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-18 | T1.4 done: sessions owned by the API (opaque hashed tokens, HttpOnly host-only cookie, Argon2id, revocation), tenant resolved from the host and the session looked up inside that tenant's scope so cross-tenant tokens are invisible; platform administrators sign in on `PLATFORM_HOST` and act on a tenant (audited); Next.js `proxy.ts` resolves the tenant, forwards `/api/v1` with `X-Forwarded-Host`, renders 404 for unknown hosts; `pnpm db:seed` implemented. Semantic query compiler (core of T1.10) landed in `packages/semantic` with 35 tests. API integration tests 13, e2e 8.                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-18 | T1.3 done: `@tessera/core` with domain errors, `createTenantContext`, `PermissionRegistry` (core permissions and seeded role sets), `AuditWriter` and `EventBus` over an `OutboxStore`; `@tessera/db` adds migration 0002 `event_outbox`, `PgAuditWriter` and `PgOutboxDrainer` with FOR UPDATE SKIP LOCKED. Tests: permission refusal and unknown-key invariant, audit row written and rolled back with its transaction, concurrent drains deliver every event exactly once, failed events retried. The BullMQ `outbox.drain` processor is wired in T1.8 when the first queue is introduced.                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-18 | T1.2 done: `@tessera/db` with migration 0001 (tenants, tenant_routing, platform_admins, users, roles, role_permissions, user_roles, audit_log), row-level security forced on every tenant-scoped table, `app.current_tenant_id()` that raises outside a scope, `tenantScope()`, `resolveTenantRoute()`, a checksum-verified SQL migration runner, and `@tessera/db/testing` with `startTestDatabase()` on Testcontainers. 14 integration tests: policy coverage, cross-tenant isolation, append-only audit log, runner idempotence. `pnpm db:migrate` verified against docker-compose.                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-18 | T1.1 done on branch `feat/t1-1-scaffold`: pnpm and Turborepo workspace, 13 workspaces with READMEs, ESLint with the `no-domain-nouns` rule, dependency-cruiser boundary rules with fixture tests, Vitest, Playwright smoke test, docker-compose, `.env.example`, CI workflow. `pnpm lint`, `typecheck`, `test`, `build` and `test:e2e` pass locally. Not yet committed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-18 | Repository documents created: architecture, constitution, glossary, ADRs 0001 to 0008, Spec 01, this tracker. No code yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
