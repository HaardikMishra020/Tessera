# Tessera

**A configurable, multi-tenant data intelligence platform.** Tessera pulls data in from APIs, databases, spreadsheets and PDFs, shapes it into the entity types each customer defines, and serves dashboards to each customer on their own subdomain. One codebase serves every customer. Customers differ only in their configuration: their users, data, metrics, pages, menus and optional modules.

The platform core holds no business concepts. "Sale", "vendor" and "concrete cube test" exist only as a tenant's configuration, so a new domain is a day of setup, not a new application.

![A tenant's dashboard in the portal, dark theme](docs/images/portal-dashboard-dark.png)

## What it does

| Data in                                                                                                                                                          | Model                                                                                                                                                             | Out                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connectors** for REST APIs, PostgreSQL, Google Sheets, CSV and XLSX uploads, and PDF documents read by an AI parser. Each one runs on a schedule or on demand. | **Entity types** the tenant defines, from optional archetypes or from scratch. **Mappings** turn raw records into typed ones, with transforms and a live preview. | **Dashboards** built on a drag-and-drop grid from KPI cards, charts, tables and filter bars, published to a menu on the tenant's own subdomain.                |
| **Raw records are kept exactly as fetched**, so any record can be replayed through a fixed parser.                                                               | A **semantic layer** of dimensions and metrics (aggregates and formulas) is the only way the UI reads data. Widgets never hold SQL.                               | **Lineage** from any number on a dashboard back to the record, the run, the parser and the raw payload it came from.                                           |
| A **review queue** holds records an AI parser was unsure about until someone checks them.                                                                        | **Roles and permissions** per tenant, and row-level security in Postgres underneath every query.                                                                  | An **AI assistant** that proposes configuration (pages, metrics, mappings) as drafts, previewed on live data. Nothing is published until a person approves it. |

## A tour

### The admin console

Every tenant administrator works in one console, with its screens grouped as Data, Model, Dashboards, Access, AI and Settings. Sources show their schedule, last run and health at a glance.

![Sources in the admin console](docs/images/console-sources.png)

### Mapping builder

A source's records are mapped onto an entity type column by column, with transforms (trim, case, concatenate, parse dates and money in a given locale) and a preview of the first row. Mappings are versioned. Because raw records are never changed, a new mapping version can replay every record a source has already fetched.

![The mapping builder for a REST source](docs/images/mapping-editor.png)

### Entity types and the semantic layer

Entity types and metrics are configuration documents. Each one can be edited in a form with pickers or as JSON, and both views are validated by the same schemas. Whole bundles of configuration can be pasted in and imported in one step.

| Entity type                                             | Metric                                              |
| ------------------------------------------------------- | --------------------------------------------------- |
| ![An entity type's fields](docs/images/entity-type.png) | ![The metric form](docs/images/semantic-metric.png) |

### Dashboard builder

Pages are laid out on a 12-column grid. Drag a widget in from the palette, place it and resize it. Page settings set filters and permissions. Every widget queries the semantic layer live, so the builder shows real numbers.

![The page builder](docs/images/page-builder.png)

### Lineage

Any record opens its lineage: the source, the run, the parser version, the confidence, and the raw payload exactly as it arrived.

![A record's lineage drawer](docs/images/record-lineage.png)

### AI assistant, with a person in the loop

Ask for "a dashboard of spending by region per month" and the assistant proposes configuration: here a metric and a page. Each object is validated against the tenant's schemas and previewed on live data. Approval creates drafts, and publishing stays a separate step.

| The proposal                                         | Its page, previewed on live data                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------- |
| ![An approved proposal](docs/images/ai-proposal.png) | ![The proposed page on live data](docs/images/ai-proposal-preview.png) |

Anthropic (Claude) and Groq are supported as providers. A recorded-fixtures provider is the default, so the whole flow runs with no API key.

### Access control

Roles are sets of permission keys registered by the platform and its modules. System roles are read-only, and custom roles can grant any mix of keys.

![A role's permissions](docs/images/roles.png)

### Light and dark, desktop and phone

Both apps open dark, and each person can switch to light. The choice is remembered and rendered on the server, so pages never flash the wrong theme. At phone width the console's sidebar folds into a menu and the portal stacks its widgets.

| Light theme, console                               | Light theme, portal                                        | Phone                                                  |
| -------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| ![Console in light](docs/images/console-light.png) | ![Portal in light](docs/images/portal-dashboard-light.png) | ![Portal at phone width](docs/images/portal-phone.png) |

## Quick start

Requires Node 22 or newer, pnpm 11 and Docker.

```
pnpm install
pnpm demo
```

`pnpm demo` copies `.env.example` to `.env` if there isn't one. It then starts Postgres, Redis and MinIO in Docker, migrates the database and seeds a `demo` tenant with live sources, uploads, a semantic model and dashboards. Last, it starts the web app, the API, the worker and a stand-in REST API. Then open:

| Who                    | URL                         | Sign in                                                        |
| ---------------------- | --------------------------- | -------------------------------------------------------------- |
| Demo tenant admin      | http://demo.localhost:3000  | `admin@demo.local` and `SEED_TENANT_USER_PASSWORD` from `.env` |
| Demo tenant viewer     | http://demo.localhost:3000  | `viewer@demo.local` and `SEED_TENANT_USER_PASSWORD`            |
| Platform administrator | http://admin.localhost:3000 | `SEED_PLATFORM_ADMIN_EMAIL` and `SEED_PLATFORM_ADMIN_PASSWORD` |

Chrome, Edge and Firefox resolve `*.localhost` on their own. If a port is taken, change the matching `*_PORT` value in `.env`. Allow a minute on first start while Next.js compiles each page.

- [docs/DEMO.md](docs/DEMO.md) is a presenter's script for the demo.
- [docs/examples/civil-engineering](docs/examples/civil-engineering/README.md) walks a domain the platform has never seen (a lab's concrete test register) from a spreadsheet to a dashboard. It includes a sample workbook and a configuration bundle you can import.

## How it is built

```
apps/web        Next.js App Router: the portal on <tenant>.<domain> and the admin console
apps/api        NestJS HTTP API
apps/worker     NestJS worker: scheduled runs, parsing, replays (BullMQ on Redis)
packages/       schemas (Zod), semantic model and query compiler, connector and parser SDKs,
                widgets, db (Drizzle, migrations, row-level security), core (tenancy,
                permissions, audit, events, AI gateway)
modules/        connectors (REST, PostgreSQL, Google Sheets, PDF), platform-bi, demo-insights
```

- **One Postgres, isolated per tenant.** Every tenant-scoped table has `tenant_id` and a row-level security policy. Every query runs inside `tenantScope()`, and every table has a cross-tenant isolation test.
- **Configuration is data.** Entity types, mappings, metrics, pages and menus are versioned documents validated by Zod schemas in `packages/schemas`. The same schemas check the forms, the JSON editor, bulk import and AI output.
- **The UI reads through the semantic layer only.** Widgets send semantic queries, and the compiler turns them into SQL behind a dialect interface. Dashboards never hold SQL.
- **Modules extend through a manifest.** They add connectors, widgets, permissions and pages, and talk to each other only through events. A module never imports another module.
- **Everything is audited.** Every state change writes an audit row in the same transaction.

The reasoning behind each choice is in [docs/adr](docs/adr). The full design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

**Stack:** TypeScript throughout · Next.js · NestJS · PostgreSQL 16 with Drizzle · BullMQ on Redis · S3-compatible storage (MinIO locally) · Zod · Recharts · pnpm workspaces with Turborepo · Vitest with Testcontainers · Playwright.

## Development

| Command            | Does                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Docker services, then web (3000), API (4000) and worker with hot reload                        |
| `pnpm test`        | Unit and integration tests (Vitest; Testcontainers for Postgres)                               |
| `pnpm test:e2e`    | Playwright end-to-end tests against the running stack                                          |
| `pnpm lint`        | ESLint with the module-boundary and no-business-nouns rules, dependency-cruiser, schema check  |
| `pnpm typecheck`   | `tsc` across every workspace                                                                   |
| `pnpm db:migrate`  | Apply the migrations to the database in `.env`                                                 |
| `pnpm db:seed`     | Platform administrator and two sample tenants                                                  |
| `pnpm gate:<nn>`   | Run an increment's gate on a fresh stack and write its evidence to `docs/specs/evidence/<nn>/` |
| `pnpm screenshots` | Retake the screenshots in this README from the running demo stack                              |

## How the work is organised

The platform is built in increments. Each one has a spec in [docs/specs](docs/specs) that is approved before any code is written, and ends in a gate that a person signs off after reviewing the evidence. [PROGRESS.md](PROGRESS.md) shows where every increment stands.

| Need                             | Document                                         |
| -------------------------------- | ------------------------------------------------ |
| What is being built and why      | [docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) |
| How it is designed               | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)     |
| Rules every contributor follows  | [docs/CONSTITUTION.md](docs/CONSTITUTION.md)     |
| Why each major decision was made | [docs/adr](docs/adr)                             |
| What to build next, in detail    | [docs/specs](docs/specs)                         |
| How far along the work is        | [PROGRESS.md](PROGRESS.md)                       |
| The one name for each concept    | [docs/GLOSSARY.md](docs/GLOSSARY.md)             |
| Instructions for coding agents   | [CLAUDE.md](CLAUDE.md)                           |

To work with a coding agent, point it at this folder. `CLAUDE.md` tells it to read `PROGRESS.md`, take the next task from the active spec, follow the constitution, and update the tracker when it finishes. Review a spec before letting an agent build it: most drift comes from a vague task filled in by guesswork.
