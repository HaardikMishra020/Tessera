# Tessera: Platform Architecture

Dec 18, 2026 · @Sneha Shah

## Purpose and scope

This document defines the architecture for Tessera, a generic, configurable, multi-tenant SaaS platform that ingests data from many sources, normalises it into tenant-defined structures, and serves analytics, dashboards, reports and business applications to each customer through their own subdomain. It is the engineering counterpart to the Product Vision and MVP Scope document dated 12 December 2026.

The central design goal is that the platform core contains no domain concepts. Entities such as sales, vendors or orders exist only as tenant configuration. Onboarding a new customer means creating configuration, not writing a new application.

Scope of this document:

- The runtime topology, tenancy model and data architecture for the MVP release, which is Business Intelligence over integrated data.
- The extension points that later phases (workflows, approvals, notifications, customer-specific applications) will build on.
- The technology stack, repository layout, core data model and build order.

Out of scope: detailed API contracts, UI designs, infrastructure sizing and the specification of individual customer modules. Those follow as separate documents once the core is built.

Decisions already taken with the product owner, which this document assumes:

| Topic                       | Decision                                                             |
| --------------------------- | -------------------------------------------------------------------- |
| Initial data volume         | Small; architecture must allow smooth migration to larger stores     |
| Who configures              | Internal platform administrators first, customer self-service later  |
| Isolation                   | Shared database with row-level security is acceptable for MVP        |
| Initial connectors          | Excel, PDF, Google Sheets, generic REST API, database                |
| Who writes customer modules | Internal developers, inside the platform repository                  |
| Common data model           | A small optional set of archetypes that tenants can extend           |
| Data freshness              | Configurable per data source by the end user, changeable at any time |
| AI provider and residency   | No constraints at present                                            |
| Stack                       | JavaScript throughout: Next.js frontend, NestJS backend              |
| Deployment shape            | Modular monolith plus worker processes for the MVP                   |
| Project name                | Tessera (domain and trademark availability still to be checked)      |

## Architectural principles

Ten principles govern every design decision below. The first three are non-negotiable: a change that violates them is rejected in review regardless of delivery pressure.

1. **No domain nouns in the core.** Platform code knows entity types, fields, metrics and pages. It never knows what a sale or a vendor is. A pull request that adds a business concept to a core package is a design error.
2. **Tenant is a first-class dimension everywhere.** Every row, job, cache key, file path and log line carries a tenant id. Isolation is enforced by the database through row-level security, not by remembering to add a where clause.
3. **Raw data is immutable and is the source of truth.** Everything downstream can be rebuilt by replaying raw records through the current parsers.
4. **Configuration is data, versioned, with draft and published states.** Entity schemas, parsers, metrics, pages, menus and permissions are rows, not code. Every change is attributable and reversible.
5. **Analytics speaks only to the semantic layer.** Dashboards, reports, exports and future natural-language querying call one query engine. No widget ever holds SQL.
6. **Connectors, parsers and widgets are plug-ins behind stable interfaces.** Adding one never touches the core.
7. **Modules extend; they do not fork.** A customer-specific need becomes a module in the shared repository, enabled per tenant, never a separate codebase.
8. **AI generates configuration, never production code.** Generated output is validated against a schema, previewed, approved and only then published.
9. **Every store sits behind an interface with a migration path.** Postgres is the first implementation, not the only one.
10. **Build the generic against the concrete.** Every abstraction is validated against at least two real pilot tenants before it is considered stable.

## System overview

The platform is a modular monolith: one TypeScript codebase deployed as a Next.js web application, a NestJS API process and a NestJS worker process that load the same modules.

![System overview: web, API, worker and the tenant-scoped stores](diagrams/system-overview.png)

Requests enter through a tenant subdomain or the platform admin host and are served by the API; anything long-running is queued to the worker over Redis. Both processes reach the stores only through tenant-scoped access, and the worker alone talks to external data sources and the AI gateway.

**Why a monolith with workers rather than services.** The MVP team is small, the domain boundaries are still being discovered, and separate services would spend weeks on network plumbing, contract versioning and distributed debugging for no user-visible benefit. A modular monolith keeps type safety across module boundaries and one test suite, while the strict module interfaces and the internal event bus keep the option open to lift a module, most likely ingestion, into its own process later. The API and worker are already separate deployments, so they scale independently from day one.

**Request path.** Next.js middleware resolves the tenant from the host name and checks the session. Server components call the API with the tenant claim in the token. The API validates permissions, runs semantic queries or configuration operations inside a tenant-scoped transaction, and returns typed results. The worker never serves HTTP; it consumes queues and emits events.

**Internal event bus.** Domain events such as record written, run completed and configuration published are emitted in-process and also persisted to an outbox table that the worker drains onto BullMQ. Modules subscribe to events rather than calling each other, which keeps the dependency graph flat and lets a future consumer, for example a columnar analytics sink, attach without changing the producer.

## Multi-tenancy and data isolation

The MVP uses one shared Postgres database with a tenant id column on every tenant-scoped table and row-level security policies enforced by the database. Application code cannot read another tenant’s rows even when a developer forgets a filter.

**Tenant resolution.** Next.js middleware reads the subdomain from the request host, looks up the tenant (cached in Redis), and forwards the tenant id to the API inside the signed session token. The API never accepts a tenant id from a request body or query string. Background jobs receive the tenant id in their payload and set it before any database access.

**Database enforcement.** Each API request and each job runs inside a transaction that first sets a session variable to the tenant id. Every tenant-scoped table has a policy restricting reads and writes to rows where the tenant id matches that variable. The application connects with a role that cannot bypass row-level security. A separate maintenance role, used only by migrations and platform-admin tooling, can.

**Platform administrators** are users with a platform-level role rather than a tenant membership. The admin console acts on a chosen tenant by setting the same session variable, so admin actions go through the same policies and leave the same audit trail.

**Other isolation points:**

- Object storage keys are prefixed by tenant id and signed URLs are issued per tenant.
- Redis cache keys and BullMQ job names carry the tenant id.
- Secrets for connectors (OAuth tokens, database passwords, API keys) are encrypted at rest with a per-tenant data key wrapped by a platform master key, so one leaked key does not expose every tenant.
- Logs and traces carry the tenant id as a structured field, never customer data.
- Rate limits and job concurrency limits are applied per tenant so one heavy tenant cannot starve the others.

**Migration path to stronger isolation.** The storage layer resolves a connection per tenant through a routing table. All tenants point at the shared database today. Moving a tenant to its own schema or its own database is a data copy plus a routing-table change. Because raw records are the source of truth, the copy can be verified by replaying and comparing record counts and hashes.

## Data architecture

Data moves through three layers, raw, typed and semantic, and only the semantic layer is visible to presentation. This is what makes the platform generic: the platform knows field types and aggregations, and tenants supply the meaning.

![Data architecture: raw, typed and semantic layers with the parsing pipeline](diagrams/data-architecture.png)

Raw records are never modified; parsing, validation, normalisation and deduplication produce typed records that keep a pointer back to their raw origin, and the semantic layer is the only path from typed records to anything a user sees.

### Raw layer

Every item a connector fetches becomes one raw record: a JSON payload for small items, or a key into object storage for files, plus a content hash, the source, stream and run it came from, an external id where the source has one, and the fetch time. Raw records are immutable and unique per stream and content hash, so refetching the same data is a no-op. Reprocessing is a replay of raw records through the current parser version, which is how parser fixes are applied retroactively and how a new store is populated.

### Typed layer

An entity type is tenant configuration: a key, a display name, an optional archetype, a list of fields with semantic types, a natural key, a time field and an optional read permission. Records are stored as JSON documents against their entity type with a hash of the natural key for deduplication. Two raw records that resolve to the same natural key merge into one typed record whose lineage lists both.

**Semantic field types.** The platform defines the type catalogue; tenants pick from it. Each type carries its own validation, normalisation and the aggregations and groupings it supports.

| Type             | Stored as                             | Normalisation                                            | Supports                                            |
| ---------------- | ------------------------------------- | -------------------------------------------------------- | --------------------------------------------------- |
| timestamp        | ISO 8601 UTC                          | Parse with configured format and timezone                | Time dimension, date grain, ranges                  |
| date             | ISO date                              | Parse with configured format                             | Time dimension, grain                               |
| money            | amount (decimal) plus ISO currency    | Locale-aware number parsing, currency default per tenant | Sum, average, min, max; conversion is a later phase |
| quantity         | decimal plus unit                     | Unit normalisation within a unit family                  | Sum, average, min, max                              |
| integer, decimal | number                                | Locale-aware parsing                                     | All aggregations                                    |
| text             | string                                | Trim, case rules                                         | Filter, search                                      |
| category         | string from a controlled list         | Map synonyms to canonical values                         | Dimension, count                                    |
| boolean          | boolean                               | Yes/no/true/false/1/0 mapping                            | Dimension, count                                    |
| reference        | id of a record of another entity type | Resolve by natural key of the target type                | Join, drill                                         |
| location         | structured address or coordinates     | Address normalisation is a later phase                   | Dimension by region                                 |
| attachment       | object storage key                    | None                                                     | Link to source document                             |

**Archetypes.** Four optional starting points with a few conventional fields. A tenant can adopt one, extend it with more fields, or define an entity type from scratch. Archetypes carry no behaviour; they only let the platform ship default parsers, metrics and widgets that work across tenants who choose them.

| Archetype   | Conventional fields                                                                                 | Typical use                          |
| ----------- | --------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Party       | name, type (person or organisation), identifiers, contact fields                                    | Customers, vendors, employees        |
| Item        | name, code, category, unit                                                                          | Products, services, SKUs             |
| Transaction | date, amount (money), counterparty (reference to Party), item (reference to Item), quantity, status | Sales, purchases, invoices, payments |
| Document    | title, source, received date, attachment, extracted text                                            | PDFs, emails, messages               |

### Semantic layer

Dimensions, measures, metrics and relations are defined over entity types and described in detail under Semantic layer and query engine. Because they reference entity types rather than tables or sources, a dashboard is unaffected when a new source starts feeding an existing entity type or when the record store changes.

## Connector and parser framework

Connectors fetch raw records from a source. Parsers turn raw records into typed records. The two are independent, so a PDF uploaded by hand and a PDF fetched from an API go through the same parser, and the same Google Sheet can feed two different entity types.

### Connector interface

Every connector is a package that implements five operations and declares a JSON schema for its own configuration (credentials, options) so the admin UI can render its setup form without connector-specific code.

| Operation                 | Purpose                                                                       |
| ------------------------- | ----------------------------------------------------------------------------- |
| testConnection            | Validates credentials and reachability before a source is saved               |
| discoverStreams           | Lists what the source offers: sheets, tables, endpoints, folders              |
| fetch(stream, checkpoint) | Returns a page of raw records plus a new checkpoint for incremental loads     |
| describeSchema(stream)    | Optional: returns column names and inferred types to pre-fill parser mappings |
| handleEvent(payload)      | Optional: accepts a webhook or file-drop event and turns it into a fetch      |

A **data source** is a saved instance of a connector for one tenant: connector type, encrypted credentials, selected streams, schedule and the parser assigned to each stream. A **connector run** records one execution: start and end time, records fetched, records written, errors, and the checkpoint reached.

### Initial connectors

| Connector                              | Pattern                                                                                                                                  | Streams                      | Incremental strategy                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------- |
| Excel (.xlsx, .csv)                    | File upload or watched storage folder                                                                                                    | One per sheet                | New file version replaces the stream; row hash for deduplication      |
| PDF                                    | File upload or watched storage folder                                                                                                    | One per document type        | Each file is one raw record; text and table extraction then AI parser |
| Google Sheets                          | Pasted link to a sheet shared with the platform service account (recommended) or open to anyone with the link; OAuth as a later addition | One per sheet tab            | Drive modified time, then row hash comparison against last run        |
| Generic REST API                       | Configured pull                                                                                                                          | One per endpoint             | Cursor or updated-since field, pagination style configured            |
| Database (Postgres, MySQL, SQL Server) | Read-only connection                                                                                                                     | One per table or saved query | Incremental cursor column, with full refresh as fallback              |

File uploads land in object storage and are then treated exactly like a fetched record, so the upload path and the connector path converge immediately.

### Parser kinds

| Parser              | Input                                                | Definition                                                                                                                                                          | Typical sources                |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Declarative mapping | Tabular or JSON raw records                          | Source field to target field map, with a transform pipeline per field (trim, parse date with format, parse number with locale, lookup, concatenate, split, default) | Excel, Sheets, API, database   |
| AI extraction       | Unstructured text, PDF text and tables, email bodies | A prompt template plus the target entity’s JSON schema; the model is forced to return a document matching the schema                                                | PDF, later Gmail and WhatsApp  |
| Code parser         | Anything                                             | A TypeScript function registered by a module, for cases neither of the above can express                                                                            | Customer-specific modules only |

All parsers produce candidate records in the same shape: entity type, field values, confidence (1.0 for declarative), and the raw record id they came from. Candidates then pass through the shared pipeline described under Data architecture: validation, normalisation to semantic field types, deduplication by natural key, and write.

### Adding a connector later

A new connector is a new package implementing the interface above, registered in the connector registry with its configuration schema and an icon. No change to the ingestion engine, scheduler, admin UI or data model is required. Gmail and WhatsApp, which the vision names, fit this contract: each message becomes one raw record and is handled by an AI parser.

## Scheduling, freshness and ingestion monitoring

Each data source carries its own schedule, set by the user when the source is connected and changeable at any time. Schedule changes take effect immediately without a deployment or restart.

**Schedule model.** A schedule is one of: an interval (every N minutes or hours), a cron expression with a timezone, event-driven only (webhook or file drop), or paused. Every source also supports a manual run from the admin UI regardless of its schedule. Minimum interval and maximum concurrent runs are platform limits applied per tenant to protect shared capacity.

**Scheduler mechanics.** The scheduler uses BullMQ repeatable jobs on Redis, one per data source, keyed by the source id. Saving a schedule removes the existing repeatable job for that key and registers the new one in the same transaction-like step. A reconciliation job runs every few minutes and compares the schedules table against Redis, repairing any drift (for example after a Redis restart). This makes Postgres the source of truth and Redis a derived cache.

**Run lifecycle.** A scheduled trigger enqueues a connector run. The worker claims it, locks the source so two runs never overlap, fetches from the last checkpoint in pages, writes raw records, and enqueues parse jobs per batch. Parse jobs produce typed records. Each stage updates the run row with counts and timings. Failures are classified as retryable (network, rate limit) or terminal (credentials revoked, schema mismatch) and retried with exponential backoff or surfaced to the user accordingly.

**Ingestion monitoring.** The admin console and, where permitted, the customer portal show per source:

- Last run status, start time, duration, records fetched, records written, records rejected.
- Next scheduled run time derived from the schedule, so users can see the effect of a schedule change at once.
- Run history with error details and a link to rejected records and their validation messages.
- Health indicators: consecutive failures, stale data (no successful run within twice the configured interval), credential expiry warnings.

Alerting on these conditions (email, webhook) is a future-phase feature, but the health indicators are computed in the MVP so alerts become a thin addition later.

## Semantic layer and query engine

The semantic layer is the single interface between data and everything that displays it. It is the highest-risk component in the platform and is built first.

**Definitions.** For each tenant, administrators (and later AI) define:

| Object         | Meaning                                                                            | Example (tenant-defined, not platform-defined)                                 |
| -------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Entity type    | A record kind with typed fields and a natural key                                  | Invoice with number, date, customer, amount                                    |
| Dimension      | A field or derived expression records can be grouped and filtered by               | Customer, region, month of invoice date                                        |
| Measure        | A numeric field that can be aggregated                                             | Amount                                                                         |
| Metric         | An aggregation of a measure with optional filters, or a formula over other metrics | Total revenue = sum(amount); Average order value = Total revenue / Order count |
| Relation       | A join between two entity types on a reference field                               | Invoice.customer references Party                                              |
| Time dimension | The field that governs date ranges and time grain for an entity type               | Invoice date                                                                   |

**Query request.** A client sends a semantic query, not SQL: a list of metrics, a list of dimensions, filters, a time range and grain, ordering, a limit and an optional drill path. The engine validates the request against the tenant’s definitions and permissions, compiles it to SQL for the current store, executes it with the tenant’s row-level security active, and returns typed columns plus metadata the widgets use for formatting (units, currency, data type).

**Compiler design.** The compiler is a pure function from (semantic query, tenant definitions, dialect) to SQL text and parameters. The dialect object encapsulates everything store-specific: how JSON fields are extracted, date truncation functions, quoting, pagination. The first dialect is Postgres over the JSONB records table. A ClickHouse or DuckDB dialect can be added later without touching the compiler core or any client.

**Cross-source analysis** works because records from different sources land in the same entity types and relations join entity types regardless of origin. An Invoice from a PDF and an Invoice from an API are the same entity type and aggregate together. Source traceability is preserved as a hidden dimension so users can still filter by origin when needed.

**Drill-down** is a server-side concept: a dashboard widget declares an ordered drill path of dimensions. Clicking a value re-issues the same query with the clicked value as a filter and the next dimension in the path as the grouping.

**Performance.** The MVP executes queries directly against Postgres with indexes on tenant id, entity type and the time dimension, plus expression indexes on frequently filtered fields created automatically when a field is marked as a dimension. Query results are cached in Redis keyed by the query hash and invalidated when the entity type receives new records. Materialised aggregate tables and a columnar store are the next steps when volume demands them, both hidden behind the dialect interface.

## Configuration-driven UI

Everything a customer sees in their portal is rendered from configuration rows by one shared frontend. No tenant has its own React application.

**Pages.** A page is a JSON document validated against a Zod schema: a layout grid, a list of widgets placed on it, page-level filters, and the permission required to see it. Dashboards and reports are both pages; a report is a page whose primary widget is a table with export enabled and whose filters are saved as a named report configuration.

**Widgets.** A widget instance names a widget type from the registry, its semantic query, and display options. The MVP widget types are KPI card, table, bar chart, line chart, pie chart, filter bar and text block. Each widget type is a React component that accepts data from the semantic layer and its options object. Modules can register additional widget types, which is the main extension point for customer-specific presentation needs.

**Dynamic filters.** Page-level filters bind to dimensions. Changing a filter re-issues each widget’s query with the filter applied. Filters can be marked as default, required or hidden, and date-range filters support presets (this month, last 30 days, year to date).

**Menus and navigation.** The menu is a tree of items stored per tenant, each pointing at a page or an external link and carrying a permission. The frontend renders only items the current user is allowed to see, and the API refuses page data to users without the permission even if they know the URL.

**Saved reports and dashboards.** Users with the right permission can save a page with its current filters under a name, share it within their tenant, and schedule exports in a later phase. Exports in the MVP are on-demand CSV and Excel for any table widget, generated by the worker and delivered as a signed download link.

**Versioning and publishing.** Pages, menus and dashboards are configuration objects with draft and published versions. Administrators edit drafts and preview them in the portal with a preview flag. Publishing promotes the draft and keeps the previous version for rollback. The customer always sees the published version.

**Portal and admin console.** Both are the same Next.js application. The admin console is a set of routes gated by platform-admin or tenant-admin roles. Because every admin action goes through the same tenant-scoped configuration APIs, enabling customer self-service later is a permission change plus UX refinement, not new backend work.

## Module architecture and extension points

A module is a folder in the shared repository with a manifest declaring what it contributes. All modules are compiled and deployed together; a tenant sees only the modules enabled for it. Customer-specific modules are written by the internal team and follow the same contract as platform modules, so there is one mechanism, not two.

**Why in-repo rather than runtime plug-ins.** The vision asks for controlled extension points and no separate codebases, and configuration by the internal team for the foreseeable future. In-repo modules give type safety across module boundaries, one test suite, one deployment and no sandboxing problem. Dynamically loaded third-party code would add a large security and operational surface for a need that does not exist yet. If external developers ever need to extend the platform, the manifest contract is the natural boundary to expose.

**Module manifest.** Each module declares, all optional:

| Contribution    | What it registers                                                    | Scope                                                                 |
| --------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Entity types    | Default entity schemas a tenant can adopt or extend                  | Seeded into tenant configuration on enable                            |
| Parsers         | Declarative mapping templates or code parsers                        | Available in the parser picker                                        |
| Connectors      | A connector implementation and its config schema                     | Available in the source picker                                        |
| Widget types    | React components plus their options schema                           | Available in the page builder                                         |
| Pages and menus | Default page and menu configuration                                  | Seeded as drafts on enable                                            |
| Permissions     | Named permissions the module checks                                  | Assignable to roles                                                   |
| API routes      | NestJS controllers mounted under a module prefix                     | Tenant-scoped automatically                                           |
| Jobs            | BullMQ processors and optional schedules                             | Run by the worker                                                     |
| Migrations      | Database migrations for module-owned tables                          | Applied with platform migrations; tables carry tenant id and policies |
| Event handlers  | Subscribers to platform events such as record written, run completed | Run in the worker                                                     |

**Enabling per tenant.** A tenant-module row records which modules are on, their version and module-level settings. Enabling a module seeds its defaults as draft configuration for that tenant; nothing goes live until an administrator publishes. Disabling hides its pages, menus and routes but keeps its data.

**Boundaries.** Modules depend on the core SDK packages and never on each other directly. Cross-module needs go through platform events or the semantic layer. This keeps the dependency graph flat and lets a module be removed without cascading changes.

**Configuration before code.** Most customer requests should be met with configuration: new entity types, parsers, metrics and pages. A code module is justified when a request needs a widget the registry lacks, a parser neither declarative mapping nor AI can express, business logic that runs on events, or a workflow with its own state. Each module proposal states which of these applies.

**Future workflows and business applications.** The event handlers and jobs contributions are the hooks the future phases use: approvals, notifications, task management and external-system actions all become modules that subscribe to events, hold their own state in module-owned tables, and present through registered pages and widgets.

## Authentication, users, roles and permissions

Users belong to exactly one tenant, except platform administrators, who belong to none and act on tenants explicitly. Authorisation is role-based with named permissions, and pages, menus, widgets, entity types and module features all reference permissions by name.

**Authentication.** Email and password with verification, plus Google sign-in, using Auth.js on the Next.js side issuing signed, short-lived session tokens that carry user id, tenant id and role ids. The API verifies the token on every request. SAML or OIDC single sign-on for enterprise tenants is a later addition behind the same session contract. Passwords are hashed with Argon2; sessions can be revoked per user.

**Tenant binding.** A session is valid only for the tenant whose subdomain issued it. A user invited to two tenants has two separate user records, which keeps isolation simple and auditable.

**Roles and permissions.** Permissions are strings in a namespace, for example pages.view, pages.edit, sources.manage, records.export, admin.users. Core and modules register their permissions at startup. A role is a tenant-scoped named set of permissions. Each tenant is seeded with Tenant Admin, Editor and Viewer roles and can create more. Users hold one or more roles.

**Resource-level permissions.** Pages and menu items carry the permission needed to see them. Entity types can optionally restrict read access to a permission, which the semantic layer enforces by refusing queries that touch a restricted entity type. Row-level restrictions within a tenant (for example a sales manager seeing only their region) are a future phase and would be expressed as mandatory filters attached to a role.

**Platform administrators** authenticate on the platform admin host, not a tenant subdomain, and choose a tenant to act on. Every admin action is written to an audit log with actor, tenant, action, target and before/after values.

**Audit log.** All configuration changes, publishes, user and role changes, credential updates and exports are recorded. The log is append-only and tenant-scoped so a tenant admin can see their own history.

## AI-assisted configuration

AI produces configuration objects, never code. Every generated object is validated against the same Zod schema a human-made one must pass, previewed on real tenant data, and placed in an approval queue. Only an approved version can be published.

**Two uses of AI in the MVP:**

1. **Extraction at ingestion time.** The AI parser sends unstructured content (PDF text and tables, later email and chat messages) to a model with the target entity’s JSON schema and a tenant-specific prompt. The model is required to return a document conforming to the schema. The result is validated, scored for confidence, and written as a candidate record. Low-confidence records go to a review queue instead of the record store.
2. **Configuration generation at setup time.** An administrator describes what they want in plain language, optionally pointing at sample data. The assistant proposes entity schemas, parser mappings, metric definitions, pages and dashboards as draft configuration.

**Generation pipeline.**

1. The administrator’s request plus relevant context (existing entity types, sample raw records, field statistics) is assembled into a prompt.
2. The model returns a structured object for the requested configuration kind.
3. The object is validated against its schema; schema failures are fed back to the model for one automatic retry, then surfaced.
4. For parsers, the draft runs against a sample of raw records and shows the mapping results side by side. For pages, the draft renders in preview mode with live data.
5. The administrator edits, approves or rejects. Approval creates a draft version attributed to the AI assistant and the approving user.
6. Publishing follows the normal versioned publish flow.

**Provider abstraction.** A single AI gateway service wraps the provider SDK, applies per-tenant usage limits, logs token counts and costs per tenant, and redacts configured sensitive fields before sending. Claude through the Anthropic SDK is the default provider. Switching or adding providers touches only the gateway.

**Guardrails.** The model never receives credentials or other tenants’ data. Prompts and outputs are stored with the resulting configuration version for audit. Generated configuration cannot grant permissions, enable modules or change schedules; those remain human actions.

## Technology stack and repository layout

One TypeScript monorepo, one deployable image, two process roles.

| Concern             | Choice                                                                                             | Reason                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Frontend            | Next.js (App Router), React, TypeScript                                                            | Subdomain routing in middleware, server components for config-driven pages             |
| Backend             | NestJS                                                                                             | Module system matches the module architecture; dependency injection for registries     |
| Database            | PostgreSQL 16                                                                                      | JSONB for records, row-level security, mature tooling                                  |
| ORM and migrations  | Drizzle ORM                                                                                        | Type-safe SQL close to the metal, which the query compiler needs; plain SQL migrations |
| Queue and scheduler | BullMQ on Redis                                                                                    | Repeatable jobs, per-queue concurrency, retries with backoff                           |
| Cache               | Redis                                                                                              | Tenant lookup, query result cache, rate limits                                         |
| Object storage      | S3-compatible (AWS S3, or MinIO for local development)                                             | Raw files, exports                                                                     |
| Validation          | Zod                                                                                                | One schema definition shared by browser, API and AI pipeline                           |
| Authentication      | Auth.js                                                                                            | Email, Google, extensible to SAML and OIDC                                             |
| Charts              | Recharts behind the widget registry                                                                | Replaceable without touching page configuration                                        |
| AI                  | Anthropic SDK behind an internal gateway                                                           | Structured output against entity JSON schemas                                          |
| Observability       | OpenTelemetry traces and metrics, structured JSON logs with tenant id                              | Vendor-neutral                                                                         |
| Monorepo tooling    | pnpm workspaces, Turborepo                                                                         | Shared packages with incremental builds                                                |
| Testing             | Vitest for units, Playwright for end-to-end, Testcontainers for Postgres and Redis                 | Row-level security is tested against a real database                                   |
| Deployment          | Docker images; API, worker and web as separate services from one build; managed Postgres and Redis | Scale API and worker independently from day one                                        |

**Repository layout.**

```
apps/
  web/            Next.js portal and admin console
  api/            NestJS HTTP entry point
  worker/         NestJS worker entry point (same modules, queue processors only)
packages/
  schemas/        Zod schemas for every configuration object; generated JSON schemas for AI
  semantic/       Semantic model types, query compiler, dialects
  connector-sdk/  Connector interface, raw record types, checkpoint helpers
  parser-sdk/     Parser interface, transform library, candidate record types
  widgets/        Widget registry and core widget components
  ui/             Shared design system components
  db/             Drizzle schema, migrations, row-level security policies, tenant routing
  core/           Tenant context, permissions, events, audit, AI gateway client
modules/
  platform-bi/    Core BI module: default archetypes, core widgets, core pages
  connector-*/    One package per connector
  <customer>-*/   Customer-specific modules
```

**Process roles.** The API process serves HTTP and never runs long jobs. The worker process runs BullMQ processors for ingestion, parsing, AI extraction, exports and scheduled maintenance. Both load the same NestJS modules; a module’s controllers are active only in the API and its processors only in the worker. This is what lets a hot module move to its own service later: deploy a third process role that loads only that module.

**Local development.** Docker Compose brings up Postgres, Redis and MinIO. Seed scripts create a platform administrator and two sample tenants with sample sources, so every developer works against a multi-tenant setup from the first day.

## Core data model

All tables except tenants, platform users and the tenant routing table carry a tenant id and a row-level security policy. Identifiers are UUIDs. Timestamps are UTC.

### Tenancy and identity

| Table             | Key fields                                                                                  | Notes                                            |
| ----------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| tenants           | id, slug (subdomain), name, status, settings                                                | Status: active, suspended                        |
| tenant\_routing   | tenant\_id, database target, schema                                                         | All rows point at the shared database in the MVP |
| users             | id, tenant\_id, email, password\_hash, status                                               | Unique on tenant\_id plus email                  |
| platform\_admins  | id, email, password\_hash                                                                   | No tenant                                        |
| roles             | id, tenant\_id, name, is\_system                                                            | Seeded: Tenant Admin, Editor, Viewer             |
| role\_permissions | role\_id, permission                                                                        | Permission is a namespaced string                |
| user\_roles       | user\_id, role\_id                                                                          |                                                  |
| audit\_log        | id, tenant\_id, actor\_id, actor\_type, action, target\_type, target\_id, before, after, at | Append-only                                      |

### Ingestion

| Table             | Key fields                                                                                                                 | Notes                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| data\_sources     | id, tenant\_id, connector\_type, name, config (encrypted), schedule, status                                                | Schedule: kind, interval or cron, timezone, paused |
| source\_streams   | id, source\_id, stream\_key, parser\_id, entity\_type\_id, checkpoint                                                      | One per selected sheet, table or endpoint          |
| connector\_runs   | id, source\_id, trigger, started\_at, finished\_at, status, fetched, written, rejected, error                              | Trigger: schedule, manual, event                   |
| raw\_records      | id, tenant\_id, source\_id, stream\_id, run\_id, external\_id, content\_hash, payload (JSONB) or storage\_key, fetched\_at | Immutable; unique on stream\_id plus content\_hash |
| parsers           | id, tenant\_id, kind, definition, version, status                                                                          | Kind: mapping, ai, code; versioned                 |
| rejected\_records | id, raw\_record\_id, parser\_id, errors, at                                                                                | Visible in monitoring                              |

### Typed data

| Table           | Key fields                                                                                                                                         | Notes                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| entity\_types   | id, tenant\_id, key, name, archetype, fields (JSONB), natural\_key, time\_field, read\_permission, version                                         | Fields: name, type, semantic type, required, options                  |
| relations       | id, tenant\_id, from\_entity\_type\_id, field, to\_entity\_type\_id                                                                                |                                                                       |
| records         | id, tenant\_id, entity\_type\_id, data (JSONB), natural\_key\_hash, raw\_record\_id, parser\_id, confidence, valid\_from, created\_at, updated\_at | Partitioned by tenant\_id; indexes on entity\_type\_id and time field |
| record\_sources | record\_id, raw\_record\_id                                                                                                                        | Many-to-one when duplicates merge                                     |

### Semantic layer

| Table      | Key fields                                                                                | Notes                                |
| ---------- | ----------------------------------------------------------------------------------------- | ------------------------------------ |
| dimensions | id, tenant\_id, entity\_type\_id, key, expression, type                                   |                                      |
| metrics    | id, tenant\_id, key, name, entity\_type\_id, aggregation, field, filters, formula, format | Formula references other metric keys |

### Presentation and configuration

| Table            | Key fields                                                                      | Notes                                           |
| ---------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| config\_objects  | id, tenant\_id, kind, key, draft (JSONB), published (JSONB), published\_version | Kind: page, menu, dashboard, report, filter set |
| config\_versions | id, config\_object\_id, version, body, created\_by, created\_at, source         | Source: human or ai                             |
| menu\_items      | Stored inside the menu config object                                            |                                                 |
| tenant\_modules  | tenant\_id, module\_key, enabled, version, settings                             |                                                 |
| ai\_generations  | id, tenant\_id, kind, prompt, output, status, reviewed\_by, config\_version\_id | Approval queue                                  |
| exports          | id, tenant\_id, user\_id, page\_id, format, status, storage\_key, expires\_at   |                                                 |

The records table is the one that grows. Everything else is configuration-sized and stays in Postgres whatever the volume.

## Scalability and migration paths

The platform starts small and every component that may need to grow has a named next step that does not change its interface.

| Component        | MVP implementation                                         | Trigger to move                                                                          | Next step                                                                                                                          | What stays unchanged                          |
| ---------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Record store     | Postgres JSONB, partitioned by tenant                      | Analytical queries above a few seconds at p95, or tens of millions of records per tenant | Add a ClickHouse dialect; stream records from Postgres into ClickHouse via the record-written event; route analytics queries there | Semantic queries, widgets, parsers, raw layer |
| Tenant isolation | Shared database, row-level security                        | Contractual or regulatory demand, or one tenant dominating load                          | Move that tenant to its own schema or database via the routing table; replay raw records to verify                                 | Application code, APIs                        |
| Raw storage      | JSONB payloads for small records, object storage for files | Raw table size or cost                                                                   | Move all payloads to object storage with Postgres holding metadata only                                                            | Raw record interface                          |
| Worker           | One worker process, queues per job kind                    | Queue latency or one job kind starving others                                            | Scale worker replicas; split queues across dedicated worker deployments by job kind or module                                      | Job definitions                               |
| API              | One API deployment                                         | Request latency                                                                          | Horizontal replicas behind a load balancer; stateless by design                                                                    | Everything                                    |
| Ingestion module | Runs inside the monolith                                   | Connector traffic or isolation needs                                                     | Deploy a process role that loads only ingestion modules; same code, separate scaling and failure domain                            | Module code, events                           |
| Query cache      | Redis result cache                                         | Cache hit rate low or dashboards slow                                                    | Materialised aggregate tables per metric and grain, refreshed on record-written events                                             | Semantic queries                              |
| AI gateway       | Direct provider calls with per-tenant limits               | Cost or latency                                                                          | Batch extraction, caching of identical prompts, cheaper models for low-risk fields                                                 | Parser definitions                            |

**Design rules that make these moves smooth:**

- Every store is accessed through one repository interface per aggregate, and the query compiler through a dialect interface.
- Domain events (record written, run completed, config published) are emitted on an internal bus from day one, so a second consumer such as a ClickHouse sink is an addition, not a refactor.
- Raw records are immutable and complete, so any downstream store can be rebuilt and verified by replay.
- No process holds state in memory between requests or jobs; all coordination goes through Postgres or Redis.
- Tenant id is part of every key, so sharding by tenant is always available as a last resort.

## MVP build order

The MVP is built in six increments. Each ends at a gate that is a working result on pilot tenant data, not a completed feature list, and the next increment does not start until the gate is met.

![MVP build order: six increments and their gates](diagrams/mvp-build-order.png)

The first increment is the longest and the most important: it proves the semantic layer and the configuration-driven renderer on real data before any connector exists. Increments 2 and 3 can overlap once the connector SDK from increment 2 is stable, and increment 5 can start in parallel with increment 4 because they touch different parts of the admin surface.

**Working rules across all increments:**

- Two or three pilot tenants are chosen before increment 1 starts, and every increment is demonstrated on their data.
- Each increment ships behind the same monorepo, deployment and test suite; there is no separate prototype codebase.
- A customer request during the build is classified as configuration, module or platform change before anyone works on it. Platform changes to the core need a written case against the architectural principles.
- Row-level security tests, replay tests and a cross-tenant access test run in continuous integration from increment 1.

Durations are intentionally not set here. They depend on team size, which is an open question, and are better estimated once increment 1 has given the team a measured velocity on this codebase.

## Risks and open questions

The largest risk is the semantic layer: it is the piece everything depends on and the easiest to get subtly wrong. It is built first and validated on real pilot data before connectors are added.

| Risk                                           | Impact                            | Mitigation                                                                                                          |
| ---------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Semantic layer too limited for real dashboards | Rework across widgets and reports | Build first; test against two pilot tenants’ actual report needs before widening scope                              |
| A domain concept leaks into the core           | Platform stops being generic      | Architecture review rule: no business nouns in core packages; archetypes are optional and tenant-extensible         |
| JSONB query performance degrades with volume   | Slow dashboards                   | Expression indexes on dimension fields, result cache, ClickHouse dialect ready as next step                         |
| AI extraction accuracy on PDFs                 | Bad data in dashboards            | Confidence threshold, review queue, validation against entity schema, samples shown before publish                  |
| Configuration sprawl per tenant                | Hard to support                   | Versioned config, export and import as templates, a template library of common setups                               |
| Row-level security bypass by a bug             | Data leak between tenants         | Database-enforced policies, application role without bypass rights, automated cross-tenant tests in CI              |
| Scheduler drift between Postgres and Redis     | Missed or duplicated runs         | Reconciliation job, source-level locks, idempotent raw writes by content hash                                       |
| Scope growth from early customers              | MVP delay                         | Every customer request classified as configuration, module or platform change; platform changes need a written case |

**Open questions to resolve during the first build increment:**

- [ ] Which two or three pilot tenants will validate the generic core, and what are their first three reports?
- [ ] Exact field type catalogue for the first release (timestamp, money with currency, quantity with unit, category, reference, text, boolean, location) and which transforms each supports.
- [ ] Whether PDF table extraction uses a library first and AI second, or AI directly on page text; decide on sample documents.
- [ ] Confidence threshold and review workflow for AI-extracted records.
- [ ] Export formats beyond CSV and Excel for the MVP, if any.
- [ ] Hosting provider and region for the first deployment.

**Decisions log.** Decisions taken so far are listed under Purpose and scope. New decisions are added here with their date and reason so the document stays the single reference for why the platform is shaped as it is.
