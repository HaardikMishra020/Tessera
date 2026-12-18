# Spec 02: Structured ingestion and demo environment

Status: In progress
Owner: Product owner
Approved on: 2026-12-18 (demo track approved for immediate build; the "after the demo" tasks are planned and sequenced, not yet scheduled)
Architecture sections: Connector and parser framework; Ingestion engine; Core data model (data_sources, connector_runs); Security (secrets at rest); Module contract; MVP build order

## 1. Goal

When this increment is done a tenant administrator can connect live sources (a Google Sheet shared by link, a REST API, a database table or query) in addition to file uploads, give each source a refresh schedule that the end user controls, and see the fetched rows normalised into typed records and served on dashboards through the same semantic layer as uploads. A demo environment (`pnpm demo`) brings up a populated tenant with sources, records and dashboards so the platform can be shown end to end in one sitting.

The increment is split into a **demo track** (T2.1 to T2.11), which is built first and gives a complete connectors → normalisation → dashboards demonstration, and **after the demo** tasks (T2.12 onwards), which complete the increment to the standard of the architecture document. Nothing in the demo track is a throwaway: every piece is production code with tests, built under the same rules as Spec 01.

## 2. Gate

On the demo environment (`pnpm demo` on a fresh machine with Docker): the `demo` tenant has three live sources beside the CSV upload: a Google Sheet shared by link (`DEMO_SHEET_URL`, or the REST stand-in when unset), a REST API (the demo stand-in server) and a Postgres table (a schema the demo seed fills in the local database, standing in for an external database). Each source has a schedule. Pressing "Run now" on each source lands typed records with lineage visible on the source's run history; the Overview dashboard (KPI, line chart by month, bar by category, filterable table) updates without any SQL in widget or page code; changing a source's schedule from 15 minutes to 5 minutes takes effect without a restart; a tenant B user sees none of it. Evidence is recorded in `docs/specs/evidence/02/` by `pnpm gate:02`. A person ticks the gate in `PROGRESS.md`.

## 3. Scope

In scope:

- Connector contract and registry in `@tessera/connector-sdk`; connectors as modules under `modules/connector-*` loaded by the host from configuration (ADR 0009).
- Data sources with configuration validated by the connector's own schema, secrets encrypted at rest, a schedule per source (manual, interval, cron), checkpoints, run history and health.
- Scheduler and `connector.run` job in the worker; manual runs from the admin console.
- Connectors: Google Sheets by link, generic REST API, Postgres database. File upload stays as it is (Spec 01).
- Parser per data source (the mapping parser from Spec 01 generalised from "upload source of an entity type" to "any source").
- Admin console: sources list, create wizard with generated configuration form, test connection, schedule editor, run history, mapping editor per source.
- Demo environment: `pnpm demo`, demo seed, stand-in REST server and database schema, demo script.
- Polish of the screens the demo touches: mapping editor as a column table, portal shell.

Out of scope (and where it is covered instead):

- PDF, email and chat sources, AI parsers (Spec 03).
- Drag-and-drop page builder, drill-down, saved reports, exports (Spec 04).
- Self-service onboarding and polished admin forms beyond the demo path (Spec 05).
- Module marketplace, AI-generated configuration (Spec 06).
- MySQL and SQL Server dialects of the database connector (follow the Postgres one; T2.13).

## 4. Requirements

### 4.1 Connector contract and modules

- R2.1 The connector SDK shall define `ConnectorDefinition`: key, name, description, a Zod configuration schema, the list of secret configuration fields, `test(config)`, optional `discoverStreams(config)` and `describeSchema(config, stream)`, and `fetch(config, stream, checkpoint)` returning pages of raw records with a new checkpoint and a done flag.
- R2.2 The connector SDK shall provide a `ConnectorRegistry` that rejects duplicate and unknown keys with typed errors and lists definitions with their configuration JSON Schema for the admin console.
- R2.3 Connectors shall be modules under `modules/connector-*`, each exporting a `ModuleManifest` with a `connectors` contribution; the API and the worker shall load the modules named in `TESSERA_MODULES` at startup through the core module loader (ADR 0009) and register their contributions. Core code never imports a module statically (R1.5 stays enforced).
- R2.4 Every raw record a connector yields shall carry an external id where the source has one, a content hash, and the stream it came from; refetching identical content shall create no new raw record (Spec 01 R1.19 applies).

### 4.2 Data sources, secrets and schedules

- R2.5 The system shall store data sources per tenant with connector key, name, configuration, stream, schedule, checkpoint, status and health, under row-level security.
- R2.6 When a data source is saved, the API shall validate the configuration with the connector's schema and encrypt the fields the connector marks secret with AES-256-GCM under the platform master key; reads shall return secret fields masked and shall never return plaintext.
- R2.7 The end user shall be able to set and later change a source's freshness: manual only, every N minutes (5 to 1440), or a cron expression with a timezone, and pause it; a change shall take effect on the next scheduler reconciliation (within one minute) without a restart.
- R2.8 When a run is requested for a source that already has a running run, the system shall skip it and record the skip; two runs of one source never overlap.
- R2.9 A connector run shall record trigger (schedule, manual, event, upload, replay), timings, fetched, written, merged, rejected, error and the checkpoint reached; the source shall carry last run time and a health of `healthy`, `warning` (last run rejected rows) or `failing` (last run failed).
- R2.10 When a run finishes fetching, the worker shall parse the run's raw records with the source's active parser in the same way as an upload, so typed records carry lineage to the run and raw records.
- R2.11 If a source has no parser, a run shall still store raw records and mark the run as awaiting a parser.

### 4.3 Connectors

- R2.12 The Google Sheets connector shall accept a sheet link shared with anyone who has the link (and an optional tab id), fetch the tab as CSV through the export endpoint, treat the first non-empty row as the header, and perform a full refresh deduplicated by row content hash.
- R2.13 The REST connector shall accept URL, method, headers, authentication (none, bearer, basic, header), a path to the records array in the response, an optional id field, pagination (none, page number, cursor in body, next URL in body) and an optional incremental parameter fed from the checkpoint.
- R2.14 The Postgres connector shall accept a connection string (secret), a table or a read-only query, an optional cursor column for incremental loads and an optional id column; it shall run inside a read-only transaction, page results, and store the highest cursor value as the checkpoint.
- R2.15 Each connector's `test` shall report reachability and the first problem in one sentence suitable for the admin screen; connectors shall never log secrets.

### 4.4 Admin console

- R2.16 The admin console shall list a tenant's sources with connector, schedule, last run, health and counts, and shall let a user with `sources.manage` create a source from a connector picker, fill a configuration form generated from the connector's JSON Schema (secret fields as password inputs), test the connection, set the schedule, save, run now, see the run history, and open the mapping editor for the source.
- R2.17 The mapping editor shall offer a column table (source column from the latest run's sample, target field, transforms) with the JSON view still available; preview and save behave as in Spec 01 R1.23.

### 4.5 Demo environment

- R2.18 `pnpm demo` shall start the local services, migrate, seed, build the demo tenant and start the apps; `pnpm demo:seed` alone shall be idempotent.
- R2.19 The demo seed shall create tenant `demo` with the archetype entity types, the Spec 01 CSV upload parsed, three live sources (Sheets when `DEMO_SHEET_URL` is set, REST stand-in, Postgres stand-in) with mappings and schedules, semantic definitions, an Overview dashboard with KPI, line chart by month, bar chart by category and filterable table, a Sources page, and a menu.
- R2.20 The REST stand-in server shall serve `fixtures/demo/*.json` with page-number pagination from `tooling/demo-server` on `DEMO_SERVER_PORT` (default 4500); the Postgres stand-in shall be schema `demo_source` in the local database, filled by the seed with rows the seed also varies on each run so a rerun shows new records arriving.
- R2.21 `docs/DEMO.md` shall hold the demo script: what to start, what to click, what to say, and the fallbacks when a live source is unavailable.

### 4.6 Demo track 2 (agent-added 2026-12-18, selected by the product owner for the demo)

- R2.22 A metric over a money field shall never add amounts in different currencies. When the tenant has a reporting currency and a rate table (configuration object of kind `fx_rates`: base currency, rates per currency with a valid-from date), the compiler shall convert each amount at the latest rate on or before the record's time-field date and return the result in the reporting currency; without them, the result shall be split by currency (an implicit `currency` dimension) and widgets shall show one value per currency.
- R2.23 If an amount's currency has no rate on or before its date, the query result shall carry a warning naming the currency and the earliest date missing, and that amount shall be left out of the converted total rather than added unconverted.
- R2.24 A user with the entity type's read permission shall open any typed record's lineage: every raw record it came from (source name and connector, run id and trigger, fetched time, external id, payload, or for a file the file name with a download link), the parser and version that wrote it, its confidence, and merges with other raw records.

## 5. Design

### 5.1 Packages and files

- `packages/connector-sdk/src/connector.ts`: `ConnectorDefinition`, `ConnectorRegistry`, `FetchPage`, `ConnectorTestResult`, `ConnectorRegistryError`. `raw.ts` keeps `FetchedRecord`, `contentHash`, `fetchedRecord`.
- `packages/core/src/module-loader.ts`: `loadModules(names, registries)`; `ModuleManifest` gains `connectors?: readonly TConnector[]`.
- `packages/core/src/secrets.ts`: `SecretBox` (AES-256-GCM, key from `TESSERA_MASTER_KEY`, 32 bytes base64), `encryptFields(doc, paths)`, `decryptFields`, `maskFields`. Per-tenant data keys wrapped by the master key arrive with T2.12.
- `packages/schemas/src/source.ts`: `scheduleSchema`, `dataSourceSchema` (name, connector, stream, config as unknown validated by the connector, schedule), `sourceHealthSchema`.
- `packages/db/migrations/0009_sources_scheduling.sql`: `data_sources` gains `stream text`, `checkpoint jsonb`, `last_run_at`, `health`; `connector_runs.trigger` gains `skipped` status handling via a new status value `skipped`; index on `(tenant_id, status)`.
- `apps/api/src/sources/*`: routes in 5.3. `apps/api/src/parsers` generalised: `ParsersService` keyed by source id; the Spec 01 entity-type routes delegate to the upload source.
- `apps/worker/src/processors/connector-run.ts` (`processConnectorRun`), `apps/worker/src/scheduler.ts` (reconciles BullMQ job schedulers `source:<id>` with `data_sources.schedule` every minute and on `sources.changed` events).
- `modules/connector-google-sheets`, `modules/connector-rest`, `modules/connector-postgres`: one package each, `src/index.ts` exports the manifest and the definition, tests with mocked `fetch` (Sheets, REST) and Testcontainers (Postgres).
- `tooling/demo-server`: stand-in REST API. `packages/db/src/demo-seed.ts` and `scripts/demo-seed.ts`: the demo tenant. `docs/DEMO.md`.
- `apps/web/app/admin/sources/**`, `apps/web/components/admin/mapping-editor/**`, `apps/web/components/portal/shell.tsx`.

### 5.2 Key interfaces

```ts
// packages/connector-sdk
export interface FetchPage {
  records: FetchedRecord[];
  checkpoint: unknown | null;
  done: boolean;
}
export interface ConnectorDefinition<TConfig = unknown> {
  key: string; // connector type stored in data_sources.connector_type
  name: string;
  description: string;
  configSchema: z.ZodType<TConfig>;
  secretFields: readonly string[]; // dotted paths inside the config
  test(config: TConfig): Promise<ConnectorTestResult>;
  discoverStreams?(config: TConfig): Promise<ConnectorStream[]>;
  describeSchema?(config: TConfig, stream: string): Promise<{ columns: string[] }>;
  fetch(config: TConfig, stream: string, checkpoint: unknown | null): AsyncIterable<FetchPage>;
}
```

Schedule document (packages/schemas):

```json
{ "kind": "interval", "everyMinutes": 15, "timezone": "Europe/London", "paused": false }
```

Jobs: `connector.run { tenantId, sourceId, runId, trigger }` on the `ingestion` queue; schedulers `source:<sourceId>` on the `ingestion` queue created by the worker's reconciler. Events: `sources.changed`, `sources.run_finished`.

### 5.3 Routes

| Route                                                                                                     | Permission       | Behaviour                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /connectors`                                                                                         | `sources.manage` | Registered connectors with name, description, JSON Schema, secret fields                                                                           |
| `GET /sources`, `POST /sources`, `GET/PUT/DELETE /sources/:id`                                            | `sources.manage` | CRUD; config validated by the connector; secrets encrypted on write, masked on read; `PUT` keeps stored secrets when the masked value is sent back |
| `POST /sources/test`                                                                                      | `sources.manage` | Runs the connector's `test` on an unsaved config (or `{ sourceId }` for a saved one)                                                               |
| `PUT /sources/:id/schedule`                                                                               | `sources.manage` | Replaces the schedule; publishes `sources.changed`                                                                                                 |
| `POST /sources/:id/run`                                                                                   | `sources.manage` | Creates a run with trigger `manual` and enqueues `connector.run`; 409 when a run is already running                                                |
| `GET /sources/:id/runs`                                                                                   | `sources.manage` | Run history, newest first                                                                                                                          |
| `GET/PUT /sources/:id/parser`, `POST /sources/:id/parser/preview`, `POST /sources/:id/runs/:runId/replay` | `sources.manage` | Parser per source (Spec 01 semantics)                                                                                                              |

## 6. Tasks

### Demo track (built first, in this order; parallel where marked)

- [x] T2.1 Connector contract and registry in `@tessera/connector-sdk`; `ModuleManifest.connectors`; core module loader (ADR 0009). (R2.1, R2.2, R2.3) Tests: registry accept/reject; loader loads a fixture module; manifest validation.
- [x] T2.2 Secrets at rest in `@tessera/core`: `SecretBox`, field encryption, masking, master key from env. (R2.6) Tests: round trip, tamper detection, masking, missing key error. (parallel with T2.3)
- [x] T2.3 Data sources: schedule and source schemas, migration 0009, repository, API routes of 5.3, parser per source with Spec 01 routes delegating. (R2.4 to R2.9, R2.11) Tests: isolation; CRUD with secret masking and keep-on-write; run request and 409; schedule update event.
- [x] T2.4 Worker: `connector.run` processor, scheduler reconciler, health and checkpoint updates, parse after fetch. (R2.7 to R2.11) Tests: processor with a fake connector (pages, checkpoint, dedup, parse, health); reconciler creates, updates and removes schedulers from source rows; overlapping run skipped.
- [x] T2.5 Google Sheets link connector module. (R2.12, R2.15) Tests: link parsing, export URL, header detection, full refresh dedup, test messages, with mocked fetch. (parallel with T2.6, T2.7)
- [x] T2.6 REST API connector module. (R2.13, R2.15) Tests: auth kinds, records path, each pagination kind, incremental parameter, error messages, with mocked fetch.
- [x] T2.7 Postgres connector module. (R2.14, R2.15) Tests: Testcontainers Postgres; table and query modes; cursor checkpoint; read-only enforcement; test messages.
- [x] T2.8 Admin console sources screens: list, create wizard with generated form, test, schedule, run now, runs, mapping per source. (R2.16) Tests: e2e `e2e/sources.spec.ts` against the REST stand-in and the Postgres stand-in.
- [x] T2.9 Mapping editor column table and portal shell polish. (R2.17) Tests: unit tests for the column-table to mapping-document conversion; e2e update of admin walkthrough. (parallel with T2.8)
- [x] T2.10 Demo environment: `pnpm demo`, `pnpm demo:seed`, `tooling/demo-server`, `demo_source` schema, `docs/DEMO.md`. (R2.18 to R2.21) Tests: seed idempotence test; demo-server pagination test.
- [x] T2.11 Gate 2 run: `pnpm gate:02`, `e2e/gate-02.spec.ts`, evidence in `docs/specs/evidence/02/`. A person ticks the gate.

### Demo track 2 (agent-added 2026-12-18, selected by the product owner for the demo; in this order, parallel where marked)

- [ ] T2.18 Currency-aware money aggregation: `fx_rates` configuration object and reporting currency in tenant settings, conversion in the compiler at the record's date, per-currency split without rates, warnings for missing rates, KPI and table widgets showing per-currency values; demo seed sets GBP as reporting currency with EUR rates. (R2.22, R2.23) Tests: compiler tests with the expected SQL for converted and split sums; missing-rate warning; widget formatting; Gate 1 and Gate 2 expected totals updated in their specs (evidence files untouched until a gate rerun).
- [x] T2.20 Record lineage: `GET /entity-types/:key/records/:id/lineage` and a record detail panel in the admin records list with the raw payload, source, run and parser. (R2.24) Tests: API test across upload, REST and merged records; permission refusal; isolation (tenant B gets 404); e2e opening a record's lineage. (parallel with T2.18)

### After the demo (planned, in order)

- [ ] T2.12 Per-tenant data keys wrapped by the master key; key rotation command; secrets re-encrypted. (R2.6 strengthened per the architecture)
- [ ] T2.13 Database connector dialects: MySQL and SQL Server behind the Postgres connector's shape. (R2.14)
- [ ] T2.14 Excel from a watched object-storage prefix: new file version replaces the stream. (architecture, Initial connectors)
- [ ] T2.15 Run failure classification (retryable, terminal), exponential backoff, source health history, `sources.health_changed` event for later alerting.
- [ ] T2.16 Schema drift detection: `describeSchema` compared with the mapping on each run; warnings on the run and the source.
- [ ] T2.17 Google Sheets incremental strategy: Drive modified time via service account, then row hash comparison.
- [ ] T2.19 Admin forms beyond the demo path: schedule presets, run detail view with rejected rows and raw sample, source pause and archive.

## 7. Test plan

Gate scenario in section 2 as `e2e/gate-02.spec.ts`. Fixtures: `fixtures/demo/parties.json`, `fixtures/demo/movements-page-*.json` for the REST stand-in; `fixtures/transactions-500.csv` and `fixtures/parties.csv` from Spec 01; `demo_source.movements` filled by the demo seed. Connector unit tests mock `fetch` with recorded responses under each module's `test/fixtures`. The Postgres connector and the processor use Testcontainers.

## 8. Open questions

- [ ] Which public Google Sheet is used in the demo? The product owner shares one by link and sets `DEMO_SHEET_URL`; until then the REST stand-in plays that role. (Product owner, before the demo)

## 9. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | By    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 2026-12-18 | Created. Split into a demo track (T2.1 to T2.11) built today and after-the-demo tasks (T2.12 onwards), at the product owner's request for a demonstrable connectors → normalisation → dashboards flow without lowering the standard of the code. ADR 0009 records host-side module loading from configuration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Agent |
| 2026-12-18 | T2.5 (agent-added): the Sheets connector takes the gid from the link fragment, then the query, then 0; published-to-web links (`/d/e/<id>`) are rejected; a sheet that is not shared is detected by 401/403/3xx or an HTML sign-in body; rows get an externalId only from an optional `idColumn` (row numbers are not stable); a header-only tab yields one empty done page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Agent |
| 2026-12-18 | T2.6 (agent-added): REST checkpoint is `{ page?, cursor?, nextUrl?, incremental? }`; only `incremental` is read on resume (sent as the parameter, pagination restarts); auth and pagination default to kind `none`, `recordsPath` to the root array; pagination and incremental parameters travel on the query string for GET and POST alike; test messages name host and status only, never the URL or secrets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Agent |
| 2026-12-18 | T2.7 (agent-added): Postgres checkpoint is `{ column, value }` with the cursor in Postgres text form; keyset on (cursor, id) when `idColumn` is set, offset paging above the lower bound otherwise, both tie-safe; NULL cursors skipped; query mode wrapped as a subquery so data-modifying CTEs are refused by the database alongside mutating functions; `pageSize` 100..10000, `statementTimeoutMs` 1000..600000.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Agent |
| 2026-12-18 | T2.9 (agent-added): the column table is the mapping editor's default view and the JSON textarea sits behind a toggle (`mapping-view-json`). `MappingEditor` is a pure component (entityTypeFields, sampleColumns, sampleRows, value, onChange, onPreview, onSave, preview, status); the uploads screen wraps it in `upload-mapping-editor.tsx` and the sources screens wrap it around their routes. The page document gains an optional `description`. Design tokens shared by portal and console live in `apps/web/app/tokens.css` until `@tessera/ui`.                                                                                                                                                                                                                                                                                                                                              | Agent |
| 2026-12-18 | T2.10 part 1 (agent-added): the demo seed test lives in `apps/worker/test` because it must drive the worker's parse step and packages may not import apps; the seed takes `parseRun` and `validateWidget` as injected callbacks; `validateWidget` extracted to `@tessera/widgets/schemas`; `fixtures/demo/db-movements.json` added so the Postgres stand-in holds rows distinct from the REST stand-in; `parties.csv` gained a Region column; `demo_source` grows by five rows per rerun while every platform table stays unchanged; the demo server joins `turbo run dev`. Live sources, mappings and schedules follow in part 2 via `seedDemoSources`.                                                                                                                                                                                                                                              | Agent |
| 2026-12-18 | T2.2 (agent-added): secret tokens are self-describing `enc:v1:...` so T2.12's per-tenant keys can coexist with stored rows; `decrypt` never attaches the cause to its error; `restoreMaskedFields` keeps the stored ciphertext byte for byte when the mask is sent back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Agent |
| 2026-12-18 | T2.3 (agent-added): `timezone` is required (default `UTC`) on `cron`, optional on `interval`, absent on `manual`; `paused` on every kind. Cron expressions get a structural field check in the schema, full parsing is BullMQ's. `PUT /sources/:id` without `config` keeps the stored configuration; the connector cannot change. Upload sources are listed but return 400 on edit, test and run. Delete is a hard delete cascading runs and raw records. The scheduler's cross-tenant read is `app.list_scheduled_sources()` (SECURITY DEFINER, returns id, tenant_id and schedule only) because the worker uses the RLS-bound role. `isConnectorDefinition` added to the connector SDK. Hosts pass `(name) => import(name)` to `loadModules` so names resolve from the host's dependencies.                                                                                                         | Agent |
| 2026-12-18 | T2.4 (agent-added): one tenant transaction per run (a failing page or parser rolls back every raw and typed record of the run and never advances the checkpoint; the failed run and health `failing` are written afterwards). Scheduler ids are `source-<id>` because BullMQ reserves `:`. A retried job for a run no longer `running` is a no-op; scheduler jobs carry no runId and create a fresh run. Health after a run with no parser is `healthy` with the run marked awaiting a parser.                                                                                                                                                                                                                                                                                                                                                                                                        | Agent |
| 2026-12-18 | T2.10 part 2 (agent-added): the seed takes `connectors`, `secretBox` and `runConnector` injected (packages import neither modules nor apps); sources are idempotent by name and connector and never updated on a rerun; only the Postgres stand-in source runs on every seed, the REST ones only until their first succeeded run; the seed never writes checkpoint or health. `scripts/demo-seed.ts` serves the REST fixtures in-process when the stand-in is down, because `pnpm demo` seeds before `turbo run dev`; a failed run is recorded, never left running. Live mappings use ISO dates and `concat(amount, currency)` for money; the parties source runs first because an unresolved `counterparty` rejects the row. A Google Sheet in `DEMO_SHEET_URL` needs columns `identifier`, `name`, `region`. The web dev server takes its port from `PORT`, set by the demo script from `WEB_PORT`. | Agent |
| 2026-12-18 | T2.8 (agent-added): the configuration form is generated client-side by `jsonSchemaForm` from the connector's JSON Schema; a discriminated union is recognised by a property that is a string constant in every `oneOf` branch; optional fields without a default are omitted so the connector's defaults apply; `scheduleSummary` says "Paused" whatever the kind. The Overview test uses `{ sourceId }` while the form is unchanged and `{ connector, config }` once edited. The mapping target entity type is chosen on first save and locked once a parser exists; the preview passes `?runId=` of the newest run with new raw records because content-hash dedup lets a later run own none. Follow-up for T2.19: the API's default preview run could prefer the newest run with raw records.                                                                                                      | Agent |
| 2026-12-18 | T2.11 (agent-added): the gate spec asserts run counts relative to the stand-in's current total and tolerates the schedule-triggered run BullMQ fires when a job scheduler is created or changed; lineage is evidenced through `GET /sources/:id/runs` counts plus typed record totals because no route exposes `record_sources` (a future admin route); the scheduler check reads the `ingestion` queue's job schedulers from Redis; evidence is written only under `GATE_EVIDENCE=1`, set by `pnpm gate:02`. `bullmq` became a root devDependency for that check.                                                                                                                                                                                                                                                                                                                                    | Agent |
| 2026-12-18 | T2.11 follow-up (agent-added): e2e specs make no assumption about source health or run timing on a database that has been running. The gate spec starts the REST stand-in itself when none answers and skips without the seeded `demo` tenant. It asserts Healthy before "Run now" only on the fresh seed `pnpm gate:02` makes. Because BullMQ fires a run as soon as a job scheduler is created, the sources spec waits for that run to finish before "Run now" (an overlapping run is correctly `skipped` as `already_running`). Product behaviour unchanged.                                                                                                                                                                                                                                                                                                                                       | Agent |
| 2026-12-18 | Demo track 2 (agent-added): the product owner selected currency-aware sums (T2.18, moved up from after the demo, now specified as conversion through an `fx_rates` table with a per-currency split as fallback) and a record lineage view (new T2.20) for the demo; R2.22 to R2.24 added.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Agent |
| 2026-12-18 | T2.20 (agent-added): lineage is `GET /entity-types/:key/records/:id/lineage` (needs `semantic.query` plus the entity type's read permission; non-uuid, unknown and other-tenant ids are 404); entries join `record_sources` to raw records, sources and runs, oldest first, several entries mean merged. Files download through `GET .../lineage/raw/:rawRecordId/file` streamed from object storage (no presign exists), only for raw records in that record's lineage. The parser version shown is the parser's current version, with `changedSinceWrite` when the parser was edited after the record's last update, because `record_sources` keeps no version (a follow-up migration could add it). A new admin Records section (`/admin/records`, gated by `semantic.query`) lists an entity type's records with a lineage drawer; none existed before.                                           | Agent |
