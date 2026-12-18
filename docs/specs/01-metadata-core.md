# Spec 01: Metadata core

Status: In progress
Owner: Product owner
Approved on: 2026-12-18
Architecture sections: Multi-tenancy and data isolation; Data architecture; Semantic layer and query engine; Configuration-driven UI; Authentication, users, roles and permissions; Technology stack and repository layout; Core data model

## 1. Goal

A running multi-tenant skeleton in which a platform administrator can create a tenant, define an entity type, upload a CSV into it, define a metric and a dimension, build a page with a table and a chart, publish it, and have a tenant user open it on the tenant's subdomain. No connectors yet: CSV upload is the only way in. This increment proves the semantic layer and the configuration-driven renderer, which everything else depends on.

## 2. Gate

On a fresh local environment: seed two tenants. For tenant A, create entity type `Transaction` from the Transaction archetype with fields date, amount, counterparty and category. Upload a CSV of at least 500 rows. Define metric Total amount (sum of amount) and dimension Category. Build a page with a KPI card, a bar chart by category and a filterable table, publish it, and open it as a Viewer user on `tenant-a.localhost`. Then log in as a tenant B user and show that tenant A's page, entity type and records are not visible or queryable. All data on the page is produced by semantic queries only; no widget contains SQL.

## 3. Scope

In scope:

- Monorepo scaffold, local environment, continuous integration.
- Tenants, tenant routing, platform administrators, tenant users, roles, permissions, audit log.
- Row-level security on every tenant-scoped table and the cross-tenant test harness.
- Entity types, semantic field types, archetypes, typed records with lineage, natural-key deduplication.
- CSV upload as a raw source with a declarative mapping parser (the parser SDK's first implementation).
- Semantic layer: dimensions, measures, metrics, relations, time dimension; the query compiler with the Postgres dialect; the semantic query API.
- Configuration objects with draft and published versions; pages, widgets (KPI card, table, bar chart, line chart, filter bar, text), menus.
- Portal rendering on tenant subdomains; a minimal admin console sufficient to perform the gate.

Out of scope:

- Connectors other than CSV upload, scheduling, monitoring (Spec 02).
- AI extraction and AI-generated configuration (Specs 03 and 06).
- Page builder UI with drag and drop, drill-down, saved reports, exports (Spec 04). In this increment pages are created through the admin API and a simple JSON form.
- Module manifest loading beyond the core BI module (Spec 06).
- Google sign-in, SSO (page-level permission and email/password are enough for the gate).

## 4. Requirements

### 4.1 Repository and environment

- R1.1 The repository shall be a pnpm workspace with Turborepo containing `apps/web`, `apps/api`, `apps/worker`, the packages and the `modules/platform-bi` module listed in `CLAUDE.md`, each with a README stating its responsibility.
- R1.2 `pnpm dev` shall start web, API and worker against Postgres, Redis and MinIO from `docker-compose.yml`.
- R1.3 `pnpm db:seed` shall create one platform administrator and two tenants (`tenant-a`, `tenant-b`) each with a Tenant Admin and a Viewer user, using credentials from `.env.example`.
- R1.4 Continuous integration shall run lint, typecheck, unit, integration and end-to-end tests on every pull request and fail on any error.
- R1.5 Lint shall fail when a file under `packages/` or `apps/` imports from `modules/`, when a module imports another module, or when an identifier matches the domain-noun deny-list.

### 4.2 Tenancy and identity

- R1.6 The system shall resolve the tenant from the request host's first label (`tenant-a.localhost:3000` resolves `tenant-a`) in Next.js middleware and reject unknown tenants with a 404 page.
- R1.7 The API shall accept the tenant id only from the verified session token, never from the body, query or headers set by the client.
- R1.8 Every tenant-scoped table shall carry `tenant_id` and a row-level security policy, and the application database role shall not be able to bypass it.
- R1.9 When a request or job starts, the system shall open a transaction and set the tenant session variable before any tenant-scoped query runs; a query outside such a scope shall fail in tests.
- R1.10 Users shall belong to exactly one tenant; the same email may exist in two tenants as two users.
- R1.11 The system shall provide email and password sign-in with Argon2 hashing and revocable sessions.
- R1.12 Permissions shall be namespaced strings registered by core and modules at startup; roles shall be tenant-scoped sets of permissions; each tenant shall be seeded with Tenant Admin, Editor and Viewer roles.
- R1.13 When a user without a page's permission requests the page or its data, the system shall refuse with 403 and record nothing in the audit log other than the refusal.
- R1.14 Platform administrators shall sign in on the platform host and choose a tenant to act on; every admin action shall run under that tenant's scope and be written to the audit log with actor, tenant, action, target and before and after values.

### 4.3 Entity types and records

- R1.15 The system shall store entity types per tenant with key, name, optional archetype, fields, natural key, time field and optional read permission, validated by the Zod schema in `packages/schemas`.
- R1.16 The system shall support the semantic field types timestamp, date, money, quantity, integer, decimal, text, category, boolean, reference and attachment with the normalisation rules in `docs/ARCHITECTURE.md`.
- R1.17 The system shall provide the four archetypes Party, Item, Transaction and Document as templates that pre-fill fields and can be extended.
- R1.18 The system shall store typed records as JSONB against their entity type in a `records` table partitioned by tenant, with natural-key hash, raw record id, parser id, confidence and timestamps.
- R1.19 When a candidate record's natural-key hash matches an existing record of the same entity type, the system shall merge it into the existing record and append the new raw record id to its lineage rather than create a duplicate.
- R1.20 If a candidate record fails validation, the system shall write it to `rejected_records` with its errors and continue with the remaining candidates.

### 4.4 CSV upload and mapping parser

- R1.21 The system shall accept a CSV or XLSX upload per entity type, store the file in object storage, and create one raw record per row with a content hash.
- R1.22 The system shall provide a declarative mapping parser: source column to target field with a transform pipeline (trim, parse date with format, parse number with locale, map value, default, concatenate, split).
- R1.23 When a mapping is saved, the system shall preview the first 50 rows mapped and validated before any record is written.
- R1.24 The system shall be able to replay all raw records of an upload through the current parser version and produce the same typed records, with a report of created, merged and rejected counts.

### 4.5 Semantic layer

- R1.25 The system shall store dimensions, measures, metrics and relations per tenant and entity type, with metrics supporting sum, count, count distinct, average, min, max, and formulas over other metrics.
- R1.26 The semantic query API shall accept metrics, dimensions, filters (equals, in, between, contains, is null), a time range with grain (day, week, month, quarter, year), ordering and a limit, and shall reject any request that names an object the tenant does not have or that the user may not read.
- R1.27 The query compiler shall be a pure function from (semantic query, tenant definitions, dialect) to parameterised SQL, with a Postgres JSONB dialect, and shall be covered by tests that assert the SQL for each operator and aggregation.
- R1.28 Query results shall include column metadata (type, unit or currency, format) sufficient for widgets to format values without further lookups.
- R1.29 Results shall be cached in Redis keyed by tenant and query hash and invalidated when the queried entity types receive new records.

### 4.6 Configuration objects, pages and menus

- R1.30 Pages, menus and filter sets shall be stored as configuration objects with a draft and a published version and a version history recording author and time.
- R1.31 A page shall be a validated JSON document with a layout grid, widgets, page-level filters and a required permission; a widget shall name a widget type, a semantic query and options validated by that widget type's options schema.
- R1.32 The portal shall render only published versions; a user with `pages.preview` may view a draft with a preview flag.
- R1.33 The widget registry shall provide KPI card, table, bar chart, line chart, filter bar and text block, each with an options schema and a storybook-style example.
- R1.34 Changing a page filter shall re-issue each widget's semantic query with the filter applied, without a full page reload.
- R1.35 The menu shall render only items whose permission the current user holds; a direct URL to a hidden page shall still be refused by the API.

### 4.7 Admin console (minimum for the gate)

- R1.36 The admin console shall allow a platform administrator to create a tenant, invite users, assign roles, create and edit entity types, upload a CSV and configure its mapping, define metrics and dimensions, create and publish a page and a menu, and view the audit log.
- R1.37 Admin screens may use generated JSON forms from the Zod schemas in this increment; polished builders arrive in Spec 04.

## 5. Design

### 5.1 Packages and files

- `packages/db`: Drizzle schema for the tables in the Core data model section of `docs/ARCHITECTURE.md` (tenancy and identity, typed data, semantic layer, presentation and configuration; the ingestion tables limited to `raw_records`, `parsers`, `rejected_records` for CSV upload). Migrations create row-level security policies in the same file as the table. `tenantScope(ctx, fn)` opens the transaction and sets `app.tenant_id`.
- `packages/schemas`: `entityType`, `field`, `semanticFieldType`, `archetype`, `mappingParser`, `metric`, `dimension`, `relation`, `semanticQuery`, `page`, `widget`, `menu`, `configObject`. JSON Schema is generated at build time into `packages/schemas/json/`.
- `packages/semantic`: `compile(query, model, dialect): { sql, params, columns }`; `PostgresJsonbDialect`; `SemanticModel` built from the tenant's definitions; validation of a query against the model and the user's permissions.
- `packages/parser-sdk`: `Parser` interface, `MappingParser`, the transform library, `CandidateRecord` type, the validate, normalise, deduplicate pipeline as `writeCandidates(ctx, candidates)`.
- `packages/widgets`: `registerWidgetType({ key, component, optionsSchema, querySpec })`; the six core widget types.
- `packages/core`: `TenantContext`, permission registry and `requirePermission`, event emitter with outbox, audit writer.
- `apps/api`: Nest modules `tenants`, `auth`, `entity-types`, `records`, `uploads`, `semantic`, `config`, `admin`. Routes under `/api/v1`.
- `apps/worker`: processors `upload.parse`, `records.replay`, `outbox.drain`.
- `apps/web`: middleware for tenant resolution; routes `/(portal)/[pageKey]`, `/(admin)/...`; the config-driven page renderer.
- `modules/platform-bi`: manifest registering the archetypes, the six widget types and the default Viewer page.

### 5.2 Key interfaces

```ts
// packages/core
export interface TenantContext {
  tenantId: string;
  userId: string | null;
  permissions: ReadonlySet<string>;
  correlationId: string;
}

// packages/semantic
export interface SemanticQuery {
  metrics: string[];
  dimensions: string[];
  filters: Filter[];
  time?: {
    field?: string;
    from: string;
    to: string;
    grain?: 'day' | 'week' | 'month' | 'quarter' | 'year';
  };
  orderBy?: { ref: string; dir: 'asc' | 'desc' }[];
  limit?: number;
}
export interface Dialect {
  compile(plan: QueryPlan): { sql: string; params: unknown[] };
}
export function compile(q: SemanticQuery, model: SemanticModel, d: Dialect): CompiledQuery;

// packages/parser-sdk
export interface Parser {
  kind: 'mapping' | 'ai' | 'code';
  parse(raw: RawRecord): Promise<CandidateRecord[]>;
}
export interface CandidateRecord {
  entityTypeId: string;
  data: Record<string, unknown>;
  confidence: number;
  rawRecordId: string;
}
```

### 5.3 Example configuration (valid against the schemas)

```json
{
  "kind": "page",
  "key": "overview",
  "permission": "pages.view",
  "filters": [{ "dimension": "transaction.category", "type": "in", "label": "Category" }],
  "layout": { "columns": 12 },
  "widgets": [
    {
      "type": "kpi",
      "x": 0,
      "y": 0,
      "w": 4,
      "h": 2,
      "query": { "metrics": ["total_amount"], "dimensions": [] },
      "options": { "title": "Total amount" }
    },
    {
      "type": "bar",
      "x": 4,
      "y": 0,
      "w": 8,
      "h": 4,
      "query": { "metrics": ["total_amount"], "dimensions": ["transaction.category"] },
      "options": { "title": "Amount by category" }
    },
    {
      "type": "table",
      "x": 0,
      "y": 4,
      "w": 12,
      "h": 6,
      "query": {
        "metrics": ["total_amount", "transaction_count"],
        "dimensions": ["transaction.counterparty"],
        "orderBy": [{ "ref": "total_amount", "dir": "desc" }],
        "limit": 100
      },
      "options": {}
    }
  ]
}
```

## 6. Tasks

- [x] T1.1 Scaffold the monorepo: workspaces, Turborepo, TypeScript config, ESLint with dependency-cruiser boundaries and the domain-noun rule, Prettier, Vitest, Playwright, docker-compose, `.env.example`, CI workflow, package READMEs. (R1.1, R1.2, R1.4, R1.5) Tests: lint fixture that violates each boundary rule fails.
- [x] T1.2 `packages/db`: tenancy and identity tables, migrations with row-level security policies, `tenantScope`, tenant routing table, migration test that rejects a tenant-scoped table without a policy. (R1.8, R1.9) Tests: cross-tenant isolation harness used by all later tasks.
- [x] T1.3 `packages/core`: `TenantContext`, permission registry, audit writer, event emitter with outbox table and `outbox.drain` processor. (R1.12, R1.14) Tests: permission refusal, audit row written, outbox drained exactly once.
- [x] T1.4 Auth and tenant resolution: Auth.js email and password, session token with tenant claim, Next.js middleware, platform administrator host, seed script. (R1.3, R1.6, R1.7, R1.10, R1.11, R1.13) Tests: unknown host 404, token from another tenant refused, e2e sign-in for both tenants.
- [x] T1.5 `packages/schemas`: all schemas in 5.1 with valid and invalid fixtures; JSON Schema generation. (R1.15, R1.31) Tests: every schema has a passing and a failing fixture.
- [x] T1.6 Entity types and semantic field types: tables, service, admin API, archetype templates, normalisation functions per type. (R1.15, R1.16, R1.17) Tests: normalisation table-driven tests per type.
- [x] T1.7 Records: partitioned `records` table, `writeCandidates` pipeline with validation, normalisation, deduplication and lineage, `rejected_records`. (R1.18, R1.19, R1.20) Tests: duplicate merge, rejection path, isolation test.
- [x] T1.8 CSV and XLSX upload: object storage client, upload API, raw record creation with content hash, `upload.parse` processor. (R1.21) Tests: idempotent re-upload creates no new raw records.
- [x] T1.9 Mapping parser: transform library, mapping schema, preview endpoint, replay processor with report. (R1.22, R1.23, R1.24) Tests: replay fixture produces identical typed records; each transform table-driven.
- [x] T1.10 Semantic model and compiler: definitions tables and API, `SemanticModel`, `compile`, Postgres JSONB dialect, permission validation. (R1.25, R1.26, R1.27) Tests: SQL snapshot per operator and aggregation; result tests on seeded data; refused query for restricted entity type.
- [x] T1.11 Semantic query API with result metadata and Redis cache with invalidation on record write. (R1.28, R1.29) Tests: cache hit, invalidation after write, metadata present.
- [x] T1.12 Configuration objects: draft and published versions, history, publish and rollback API, pages, menus, filter sets. (R1.30, R1.32) Tests: viewer sees published only; preview permission sees draft.
- [x] T1.13 Widget registry and six core widgets with options schemas and examples; `modules/platform-bi` manifest registering them and the archetypes. (R1.33) Tests: schema tests per widget; registry rejects unknown type.
- [x] T1.14 Portal page renderer: route per page key, layout grid, widgets bound to semantic queries, page filters re-querying, menu rendering by permission. (R1.34, R1.35) Tests: e2e page renders from a published config; hidden page URL refused.
- [x] T1.15 Minimum admin console: tenant creation, users and roles, entity type editor, upload and mapping screens, metric and dimension editor, page and menu JSON forms, audit log view. (R1.36, R1.37) Tests: e2e admin walkthrough used by the gate.
- [x] T1.16 Gate run: script that performs the gate scenario end to end on a fresh environment and records the evidence (screenshots and query log showing no SQL in widget code) in `docs/specs/evidence/01/`. A person ticks the gate in `PROGRESS.md`.

## 7. Test plan

The gate scenario in section 2 is the end-to-end test `e2e/gate-01.spec.ts`. Fixtures: `fixtures/transactions-500.csv` with deliberate duplicates, bad dates and two currencies to exercise deduplication, rejection and money normalisation. Seed data: two tenants, three roles each, one Viewer and one Tenant Admin per tenant.

## 8. Open questions

- [ ] Which two or three pilot tenants provide real CSVs for the gate, and what is their first report? (Product owner, before T1.9)
- [ ] Locale defaults for number and date parsing when a tenant has not set one. Proposed: en-GB dates, dot decimal. (Product owner, before T1.9)
- [ ] Hosting provider for the first shared environment. (Product owner, before T1.16)

## 9. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | By                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 2026-12-18 | Created from the architecture document's build order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Architecture session |
| 2026-12-18 | T1.16 complete. (agent-added) The gate is `pnpm gate:01`: `docker compose down -v` (skipped with `--keep-data`), up, migrate, seed, then `e2e/gate-01.spec.ts` on one worker; the spec is also part of `pnpm test:e2e` and tolerates an environment where its objects already exist (a replay then merges instead of creating; a re-upload of the same file holds no raw records, so the run that does is the one replayed). Decisions: the worker serves `GET /healthz` on `WORKER_PORT` (default 4001) from a plain `node:http` server because Playwright can only wait on a URL; `fixtures/parties.csv` holds the six counterparties so the archetype's `counterparty` reference resolves (an unresolved reference rejects the row); the `item` type is created too because the archetype references it; Amount and Currency feed the one money field through `concat`, which money normalisation reads the ISO code from, so both currencies survive (the metric sums them as one number formatted in GBP; conversion is out of scope); the mapping preview defaults to the latest _upload_ run, since a replay run has no raw records; docker-compose pins `name: tessera` so a second checkout reuses the containers. Expected counts are computed from the fixture by the test: 535 rows, 520 raw records, 8 rejected, 512 typed. Everything went through the screens; the API was read only for run status polling and the current `main` menu draft. Evidence folder ignored by Prettier because the test writes it. | Agent                |
| 2026-12-18 | T1.14 complete. (agent-added) The portal registers widget types from `@tessera/widgets` directly because `apps/` may not import `modules/` (R1.5); manifest loading by the host is Spec 06. Page-level filters render as a filter bar; every filter source (page bar or `filter_bar` widget) owns the dimensions its type reports through `WidgetTypeDefinition.filterDimensions` and replaces only those in one shared filter state. Merge: `in` becomes a query filter (empty means none); `date_range` becomes `time` on the dimension keeping the widget's grain, or from/to only when the widget already has `time`; the inclusive `to` date becomes the next day because the compiler's range is half-open. Filter state lives in the URL via `history.replaceState`. `executeCompiled` binds arrays with `sql.param` (Drizzle expanded them into a list, so `in` filters failed through the API).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Agent                |
| 2026-12-18 | T1.15 complete. (agent-added) The admin console is one Next.js route tree under `/admin`, served on the platform host and on tenant hosts for users whose roles carry a section's permission; each section is gated by permission, not by host. Screens are generated JSON forms (R1.37): a textarea plus an outline of the JSON Schema produced by `jsonSchemaOf`, with the API's message and Zod issues beside the form. Tenant creation runs through `provisionTenant` in `@tessera/db`, the same function the seed uses, in one application-role transaction; `app.ensure_records_partition` is SECURITY DEFINER with a pinned search_path (migration 0008) because partition creation needs ownership of `records`. "Invite" means creating an active user with a password told out of band; mailed invitations are Spec 05. Roles are referenced by id. The auth guard attaches the acting tenant so `/auth/me` names it on the platform host. BullMQ custom job ids map `:` to `-`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Agent                |
| 2026-12-18 | T1.13 complete. (agent-added) `ModuleManifest` lives in `@tessera/core` and is generic over contribution shapes, so core stays free of React and of the schemas package; each kind's full type and registration function live in the package that owns it. `@tessera/widgets/schemas` is a React-free subpath the API validates pages with (dependency-cruiser rule plus a source-scan test keep it so). Each widget type carries a `querySpec` (cardinality of metrics and dimensions, time required/optional/none) and `checkQuery` turns it into issues at page save. Components receive parsed options, the result (`ColumnMeta[]` plus rows), loading, error, the originating query and `onFilterChange`; all formatting goes through one `formatValue`; percent metrics are fractions; dates render in UTC. The filter bar emits `in` and `date_range` values and never fetches.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Agent                |
| 2026-12-18 | T1.12 complete. (agent-added) A configuration object has one version counter (`draft_version`): a draft save bumps it, a publish reuses it (`published_version = draft_version`), a rollback creates a new version copied from an older one (state `rolled_back`, `source_version`) and sets it as both draft and published, so history is forward-only and no version number is reused. Kind URL segments are `pages`, `menus`, `filter-sets`. A page is served (published or draft) only to callers holding its own permission, which must be registered at save time; menu visibility also hides items whose page is unpublished or not permitted. Widget options validation (R1.31) is injected through `WIDGET_OPTIONS_VALIDATOR` so the API does not import the widget registry. `config_object_versions` references `(tenant_id, object_id)` because foreign-key checks bypass row-level security. Events: `config.changed`, `config.published`, `config.deleted`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Agent                |
| 2026-12-18 | T1.11 complete. (agent-added) Cache key = tenant + sha256 over canonical JSON of the validated query, a hash of the built semantic model definition and the Redis write version of each entity type the compiled query reads (`CompiledQuery.entityTypeIds`), so a definition change or a record write to any read type is a miss without a scan. Versions live at `tessera:semantic:v:<tenant>:<entityTypeId>`, bumped by the API after its records transaction commits and by the worker after a parse or replay job commits (key scheme shared from `@tessera/semantic`). `explain=true` bypasses the cache; 403 and 400 are never cached.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Agent                |
| 2026-12-18 | T1.10 complete. (agent-added) Relations are not stored: every reference field is a relation, so the model cannot drift from the entity types. A definition is accepted only if `buildModel` succeeds with it in place, and a metric another formula references cannot be deleted. Compiled SQL carries no tenant predicate and is executed through `executeCompiled` inside `tenantScope`, so RLS is the isolation. Numeric aggregates arrive as Postgres numeric strings; widgets format them with the column metadata. R1.28 metadata ships here; T1.11 keeps only the Redis cache.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Agent                |
| 2026-12-18 | T1.9 complete. (agent-added) One active mapping parser per upload source, versioned in place with an optimistic `?version=` check; preview is `writeCandidates` in dry-run mode over the latest upload so numbers match what a real parse would do. A replay is its own `connector_runs` row (trigger `replay`, metadata `replays`) carrying the report, and clears earlier rejections of the replayed raw records first. Transform failures travel on the candidate as a marker the pipeline turns into a rejection error.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Agent                |
| 2026-12-18 | T1.8 complete. (agent-added) An upload source is one `data_sources` row of connector type `upload` per entity type; each file is one `connector_runs` row with trigger `upload`. Raw record content hash covers the row cells only, so identical rows in one file collapse into one raw record (natural-key deduplication would merge them anyway). Jobs carry ids only and are enqueued after the transaction commits. The worker exposes a `ParserFactory`; T1.9 registers the mapping parser there. `outbox.drain` runs as a BullMQ job scheduler every 5 seconds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Agent                |
| 2026-12-18 | T1.7 complete. (agent-added) `records` is LIST-partitioned by `tenant_id` with a default partition; `app.ensure_records_partition(tenant_id)` creates a tenant's partition at seed and tenant creation. Merge semantics: new non-null values win, silent fields keep their old values, confidence takes the minimum, lineage rows accumulate in `record_sources`. Reference fields given as text are resolved against the target type's single-field natural key; a target with a composite natural key must be given a record id. `source_streams` is deferred to Spec 02; an upload is one data source with one run per file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Agent                |
| 2026-12-18 | T1.6 complete. (agent-added) Relations are not a separate table: a `reference` field with `referenceTo` is the relation, and the semantic model derives `RelationDef`s from fields. Entity type definitions are one validated JSONB document with `version` for optimistic concurrency; the key never changes. Normalisation lives in `@tessera/parser-sdk` so the write pipeline and the preview endpoint share it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Agent                |
| 2026-12-18 | T1.5 complete. (agent-added) The four archetype templates live in `@tessera/schemas` as data until module manifests own them in Spec 06; `apps/` may not import `modules/`. Schemas validate one document each; cross-object references are checked by the persisting service.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Agent                |
| 2026-12-18 | T1.4 complete. (agent-added) Deviation from the Auth.js wording in R1.11 and the architecture document: sessions are owned by the NestJS API (table `sessions`, opaque token hashed with SHA-256, 12-hour expiry, revocable), issued as a host-only HttpOnly cookie. Auth.js with a credentials provider forces JWT sessions and cannot revoke them; the API-owned session also keeps R1.7 trivial because the token is looked up inside the tenant scope of the host that presents it. Google sign-in later attaches to this contract. The API trusts `X-Forwarded-Host` from the Next.js proxy and must not be exposed to browsers directly in production. NestJS constructor parameters carry explicit `@Inject()` because tsx and esbuild emit no decorator metadata.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Agent                |
| 2026-12-18 | T1.3 complete. Decisions: `event_outbox` is a platform-level table without row-level security so the worker drains all tenants in one pass; payloads carry ids and counts only and subscribers open their own `tenantScope()`. `@tessera/db` depends on `@tessera/core` (core stays dependency-free). The `outbox.drain` BullMQ processor in `apps/worker` is deferred to T1.8, which introduces the first queue; until then `EventBus.drain()` is called directly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Agent                |
| 2026-12-18 | T1.2 complete. Notes for later tasks: add every new tenant-scoped table to a migration together with its policy (the policy-coverage test fails otherwise); a platform table keyed by tenant_id with no tenant data must be added to the explicit list in `packages/db/test/policy-coverage.test.ts`; use `expectDbError` from `@tessera/db/testing` because Drizzle wraps driver errors; docker-compose host ports are configurable through `.env` because developer machines often already run Postgres and Redis.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Agent                |
| 2026-12-18 | T1.1 complete. Notes for later tasks: packages export TypeScript source (`exports: ./src/index.ts`) and apps compile it; TypeScript is pinned to 5.x for NestJS decorator metadata; `pnpm db:migrate` and `pnpm db:seed` are placeholders until T1.2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Agent                |
