# Demo script

How to run and present the Tessera demo environment (Spec 02, R2.18 to R2.21). The demo shows the platform's core flow end to end: data arrives from several sources, is normalised into tenant-defined entity types, and is served on dashboards through the semantic layer, on the tenant's own subdomain, with other tenants seeing none of it.

Everything the demo shows is tenant **configuration** on a generic platform. The code knows entity types, fields, metrics and pages; "transaction", "party" and "region" exist only in the `demo` tenant's rows.

## 1. Prerequisites

- Node 22 or newer, pnpm 11, Docker Desktop running (Postgres 16, Redis 7 and MinIO come up in compose).
- A browser that resolves `*.localhost` to `127.0.0.1` (Chrome, Edge and Firefox do; no hosts-file entry is needed).
- Ports 3000 (web), 4000 (API), 4001 (worker probe), 4500 (REST stand-in), 5432, 6379, 9000 free, or changed in `.env`.
- Optional: a Google Sheet shared with "anyone with the link" in `DEMO_SHEET_URL`, with the header row `identifier`, `name`, `region` and the eight parties of `fixtures/demo/parties.json` (or your own; `identifier` is the natural key the transactions reference). When the variable is empty the parties come from the REST stand-in instead.

## 2. Start

```
pnpm install
pnpm demo
```

`pnpm demo` (`scripts/demo.ts`) copies `.env.example` to `.env` when missing, then runs in order:

1. `docker compose up -d --wait`: Postgres, Redis, MinIO.
2. `pnpm db:migrate`: the platform migrations.
3. `pnpm db:seed`: the platform administrator and tenants `tenant-a`, `tenant-b`.
4. `pnpm demo:seed`: the `demo` tenant (section 3), including one run of every live source. The REST stand-in is not up yet at this point, so the seed serves the fixtures itself on `DEMO_SERVER_PORT` for the duration of the seed. Idempotent: run it again at any time to restore the demo state.
5. `turbo run dev`: the web app, the API, the worker and the REST stand-in (`@tessera/demo-server`, which the Turborepo `dev` task includes because the package has a `dev` script). `DEMO_SERVER_MUTATE` defaults to `1` here so the stand-in grows on every first-page request.

The script prints the URLs and credentials from `.env`. Defaults:

| Who                    | URL                              | Sign in                                                       |
| ---------------------- | -------------------------------- | ------------------------------------------------------------- |
| Platform administrator | `http://admin.localhost:3000`    | `SEED_PLATFORM_ADMIN_EMAIL` / `SEED_PLATFORM_ADMIN_PASSWORD`  |
| Demo tenant admin      | `http://demo.localhost:3000`     | `admin@demo.local` / `SEED_TENANT_USER_PASSWORD`              |
| Demo tenant viewer     | `http://demo.localhost:3000`     | `viewer@demo.local` / `SEED_TENANT_USER_PASSWORD`             |
| Another tenant         | `http://tenant-a.localhost:3000` | `admin@tenant-a.local` / `SEED_TENANT_USER_PASSWORD`          |
| REST stand-in          | `http://localhost:4500`          | none; `GET /api/parties`, `GET /api/movements?page=1&size=50` |

Allow a minute on first start for Next.js to compile the pages you open.

## 3. What the seed builds

`pnpm demo:seed` runs `seedDemo` from `@tessera/db` (`packages/db/src/demo-seed.ts`) through `scripts/demo-seed.ts`. It uses the same repositories, audit rows and outbox events as the API screens, under the system actor, inside `tenantScope`; the only hand-written SQL is the `demo_source` stand-in, which is not platform data.

- Tenant `demo` ("Demo organisation") with the standard roles and the two users above.
- Entity types `party` (archetype plus a `region` category field), `item` and `transaction` from the archetypes.
- `fixtures/parties.csv` (six parties with a region) and `fixtures/transactions-500.csv` (535 rows, 520 distinct, 8 bad dates) uploaded to each type's upload source, stored in object storage, saved with a mapping parser and parsed synchronously through the worker's own `processParseJob`. Result: 6 parties, 512 transactions, 8 rejected rows with their reasons.
- Dimensions `transaction.category`, `transaction.occurred_at`, `transaction.counterparty`, `party.region`; metrics `total_amount` (sum of amount, money GBP), `record_count` (count), `average_amount` (formula `total_amount / record_count`).
- Page `overview`: filter bar (category, date range), three KPI cards, line chart by month, horizontal bar by category, table by counterparty. Page `by_region`: bar and table by `party.region`, reached through the archetype's `counterparty` reference. Menu `main` with both. All published.
- Schema `demo_source` in the local database with table `movements` (300 rows from `fixtures/demo/db-movements.json`) and function `demo_source.add_movements(n)`. It stands in for an external database the Postgres connector reads; every rerun of the seed adds five rows so "new records arriving" can be shown.
- Three live sources (`packages/db/src/demo/sources.ts`), created as `POST /sources` would create them: configuration validated by the connector's own schema, secrets encrypted with `TESSERA_MASTER_KEY`, audit row and `sources.changed` event, and a mapping parser saved on each source. The seed then runs each once through the worker's `processConnectorRun`, so run history, health, checkpoints and records are in place before the apps start.

  | Source               | Connector       | Reads                                                                                                                                            | Schedule         | Maps onto                                                                                                                  | First run                                     |
  | -------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
  | `Parties API`        | `rest_api`      | `GET http://localhost:4500/api/parties` (root array, `idField: identifier`)                                                                      | manual           | `party`: identifier, name, region                                                                                          | 8 fetched, 2 created, 6 merged with the CSV's |
  | `Parties sheet`      | `google_sheets` | `DEMO_SHEET_URL` (`idColumn: identifier`); created instead of `Parties API` when the variable is set                                             | manual           | `party`: identifier, name, region                                                                                          | as the sheet holds                            |
  | `Movements API`      | `rest_api`      | `GET http://localhost:4500/api/movements?page=N&size=100` (`recordsPath: items`, `idField: id`)                                                  | every 15 minutes | `transaction`: reference, occurred_at, amount + currency → money, counterparty → `party` by identifier, category, quantity | 400 fetched, 400 created                      |
  | `Movements database` | `postgres`      | table `demo_source.movements` in the local database, `cursorColumn: updated_at`, `idColumn: id` (`DATABASE_URL` as the secret connection string) | every 5 minutes  | `transaction`: reference, occurred_at, amount + currency → money, counterparty → `party` by identifier, category           | 300 fetched, 300 created                      |

  A rerun of the seed leaves existing sources untouched (a schedule changed during a rehearsal survives) and runs only `Movements database` again, which picks up the five rows the rerun added through its `updated_at` cursor. The other sources ran once and wait for the scheduler or "Run now". After the first `pnpm demo:seed`: 8 parties and 1,212 transactions (512 CSV + 400 REST + 300 database); each rerun adds 5.

## 4. Storyline

Keep the browser at a comfortable zoom; every screen is a plain list or form, nothing is hidden behind test ids.

1. **Platform administrator** — open `http://admin.localhost:3000`, sign in with the platform administrator. The console lists the tenants (`tenant-a`, `tenant-b`, `demo`). Say: one platform, many tenants, each on its own host; the administrator acts on a tenant explicitly and every action is audited.
2. **Act on tenant demo** — choose `demo` under "Act on a tenant". Open Entity types: `party`, `item`, `transaction`, each created from an archetype. Open `transaction`: fields with semantic types (date, money, reference to `party`, category), a natural key, a time field. Say: this is configuration, not code; the platform core holds no business nouns.
3. **Sources list** — open Sources. Five rows: the two upload sources (`Uploads: party`, `Uploads: transaction`) and the three live ones, each with connector, schedule, last run and health `healthy`. Open `Uploads: transaction` and show the upload run: 535 rows read, 520 raw records, 512 written, 8 rejected. Open its mapping: column to field, with transforms (`parse_date dd/MM/yyyy`, `concat` of Amount and Currency). Say: raw records are immutable; the parser can be changed and replayed; every typed record keeps its lineage to the raw row.
4. **Run a source** — open `Movements API` and press "Run now". The REST stand-in appends three movements on every first-page request (`DEMO_SERVER_MUTATE=1`), so the run history gains a row with `fetched 403, written 3, merged 0` (the 400 already held are recognised by content hash and create no raw record). Open the source's mapping: same editor as the upload, `amount` and `currency` concatenated into one money field, `counterparty` resolved to a `party` by identifier. Then `Movements database`: in a terminal add rows to the stand-in table (section 4a) and press "Run now"; the run fetches exactly the new rows through the `updated_at` cursor and the checkpoint on the source moves. Say: one code path for a CSV, an API and a database; the connector is a module, the mapping is configuration.
   - **Schedule change** — on `Movements API` change the schedule from every 15 minutes to every 5 minutes and save. The worker's reconciler (`sources.changed` event, and once a minute regardless) updates the BullMQ job scheduler within a minute; no restart. The run history then grows on its own every five minutes while you continue.
5. **Records appear** — open the records list of `transaction`: typed, normalised values (dates as ISO, money with currency, counterparties resolved to party records). Open a rejected row: the message names the field and the rule.
6. **Dashboard** — open Pages, then `overview`: the document is JSON with widgets, each with a semantic query (metrics, dimensions, time grain) and options; no SQL anywhere. Open Semantic to show the metric and dimension definitions behind the keys.
7. **Viewer on demo.localhost** — in a second window open `http://demo.localhost:3000`, sign in as `viewer@demo.local`. The menu shows Overview and By region. Overview: KPI total, record count, average; total by month; bars by category; table by counterparty. By region: amounts grouped by a field of the referenced party.
8. **Change a filter** — pick a category in the filter bar: every widget re-queries, the URL carries the filter (`?f.transaction.category=rent`), no page reload. Pick a date range: the line chart keeps its month grain inside the new range.
9. **Tenant isolation** — in a private window open `http://tenant-a.localhost:3000`, sign in as `admin@tenant-a.local`: no Overview page, no `transaction` type, nothing of the demo tenant. Say: row-level security on every tenant-scoped table, set per transaction; the API cannot query outside a tenant scope even by mistake.

### 4a. Showing new rows arrive

The two stand-ins change on demand, so a run has something to pick up:

- REST stand-in: started by `pnpm demo` with `DEMO_SERVER_MUTATE=1`, it appends three movements whenever page 1 is fetched. Any run of `Movements API`, manual or scheduled, therefore finds new rows. Hit `http://localhost:4500/api/movements?page=1` in the browser to grow it by hand (watch `total`).
- Database stand-in: add rows with the function the seed created, then run `Movements database` (or wait for its 5-minute schedule):

  ```
  docker compose exec postgres psql -U tessera_admin -d tessera -c "SELECT demo_source.add_movements(5)"
  ```

  or, without Docker's shell, `psql "$DATABASE_MAINTENANCE_URL" -c "SELECT demo_source.add_movements(5)"`. Running `pnpm demo:seed` again does the same (five rows) and also runs the database source immediately, so the records show without waiting.

Expect the Overview KPI "Records" to rise by the rows added, the bar by category and the table by counterparty to move, and the new rows to sit in the current month of the line chart.

### 4c. Building a page

The tenant's administrator builds a dashboard without engineering help and without touching JSON (Spec 04, section 2). Sign in on `http://demo.localhost:3000` as `admin@demo.local`; keep the Viewer's window from step 7 open beside it.

1. **Start from blank** — Admin → Pages → "New page from blank". Key `cash_overview`, title "Cash overview", Start. The palette on the left lists the widget types from the registry with their descriptions; the canvas is an empty 12-column grid; the right-hand panel shows page settings. Say: a page is a configuration document; the builder is just another way to write it.
2. **KPI card** — click KPI card in the palette. It lands in the first free cell at its default size and is selected. In the inspector choose Metric "Total amount" and type the title "Total amount". The value appears on the canvas at once. Say: the inspector offers only what `GET /semantic/catalog` lists for this tenant; there is nothing to misspell.
3. **Line chart** — click Line chart. Tick "Total amount", tick the time range, choose Time dimension "Date" (`transaction.occurred_at`), grain Month, from 2025-12-01 to 2027-01-01. Title "Total amount by month". Under Options tick "show dots": the options form is generated from the widget type's options schema, the same code as the connector forms.
4. **Bar chart** — click Bar chart. Tick "Record count", Group by "Category", Add sort (`record_count`, descending), limit 5. Title "Records by category"; Options → orientation horizontal. At most five bars appear.
5. **Table** — click Table. Tick "Total amount" and Group by "Region" (`party.region`). Say: region is a field of the party the transaction references; the catalog offers it through the relation and the compiler writes the join, so the builder never knows a table.
6. **Arrange** — drag the line chart's bottom-right corner three columns to the right. Focus the KPI card's handle (the name bar at its top) and press shift and arrow down twice to make it as tall as the chart. Drag the table by its handle onto the bar chart's cell: the table takes the cell and the bar chart is pushed down. Press Undo (both go back), then Redo. Focus the bar chart's handle and use the arrow keys to bring it up beside the table. Say: everything snaps to whole cells, nothing can overflow the 12 columns, overlaps push widgets down, and every drag or key press is one undo step.
7. **Page filters** — Page settings → Add page filter: Dimension "Category" (choose several values). Add page filter again: Dimension "Date", control Date range, label "Period". The filter bar appears above the canvas; pick a category there and watch every widget re-query (one bar, a smaller KPI); clear it again. Say: this is the live preview, the same widget components and the same semantic query API the portal uses; the preview filter is not saved.
8. **JSON view** — open Edit JSON: the same document, with the queries the inspector built and no SQL. Optionally change the page description and apply: it shows in page settings, and Undo takes it back in one step. Close without changes if time is short.
9. **Save, publish, menu** — Save ("Saved draft version 1."; the address becomes `/admin/pages/cash_overview/build`), Publish, then "Add to menu": label "Cash overview", position "After Overview", Add and publish the menu.
10. **Viewer** — in the Viewer's window reload: "Cash overview" is in the menu. Open it, pick a category and a date range in the filter bar; every widget re-queries in place and the URL carries the filters. Then open `http://demo.localhost:3000/admin/pages/cash_overview/build` as the Viewer: the standard refusal naming `pages.edit`.

Talking points:

- **No engineering help.** The administrator chose widgets, metrics, dimensions, grain, sort, limit, options and filters from lists the platform derived from the tenant's own definitions; nothing was typed that the platform could not check.
- **One document, two views.** The canvas and the JSON view edit the same page document; it is validated by `pageSchema` and each widget type's options schema in the browser before saving and again by the server, and versioned like every other configuration object.
- **No SQL in configuration.** The stored page holds semantic queries (`metrics`, `dimensions`, `time`, `filters`, `orderBy`, `limit`) only; the compiler produces SQL from the tenant's model at query time, and the builder's code passes the same no-SQL scan as the widgets.
- **Permissions.** Building needs `pages.edit`, publishing `pages.publish`; a Viewer sees the published page and nothing of the builder.

To rehearse again on the same database, run `pnpm demo:seed` (it republishes the demo menu `main`, which drops the new entry) and delete `cash_overview` on its screen in Admin → Pages ("Delete page"); the seed leaves pages it did not create alone.

## 5. Talking points

- **No domain nouns in the core.** "Transaction", "party", "region", "total amount" are rows in `entity_types`, `semantic_definitions` and `config_objects`. A lint rule refuses business nouns in `apps/` and `packages/`. A new customer is configuration or a module, never a fork.
- **Three layers of data.** Raw records (immutable, content-hashed, stored as fetched), typed records (validated and normalised into entity types, deduplicated by natural key, with lineage to the raw rows), and the semantic layer (dimensions and metrics compiled to SQL by the platform). Fix a parser and replay; never edit data by hand.
- **Connectors are modules.** Each connector is a package loaded from configuration (`TESSERA_MODULES`), with its own config schema, test, and fetch with checkpoints. Sources, schedules and runs are generic; the stand-ins show the same code paths a customer's API or database would use.
- **Row-level security.** Every tenant-scoped table carries `tenant_id` and a policy created in the same migration; the application role cannot bypass it; a transaction-local setting names the tenant and a query outside a scope raises.
- **Semantic queries only.** Widgets and pages send `{ metrics, dimensions, filters, time }`; the compiler produces SQL from the tenant's model, enforces read permissions per entity type, and the result cache invalidates when records are written.
- **Audit and events.** Every state change writes an audit row and an outbox event in the same transaction; the worker drains the outbox.

## 6. Fallbacks

| Problem                                              | Do this                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DEMO_SHEET_URL` not set or the sheet is unreachable | Without the variable the seed creates `Parties API` on the REST stand-in instead of `Parties sheet`; tell the Sheets story on that source (same connector contract, same mapping). If the sheet source exists but fails (`health: failing`, message "not shared" or a network error), press "Run now" on `Parties API` after clearing the variable and reseeding, or show the failed run as the error-reporting example. |
| A live source shows `failing` after the seed         | The run's error is on the run row (Sources → source → runs). The REST stand-in was not reachable (`DEMO_SERVER_PORT` taken) or the database connection string in `DATABASE_URL` changed; fix the cause, then "Run now". The seed never leaves a run "running".                                                                                                                                                           |
| Worker slow or a run stays "running"                 | Press "Run now" again, or refresh the run history; the worker probe is `http://localhost:4001/healthz`.                                                                                                                                                                                                                                                                                                                  |
| Dashboard shows stale numbers after a reseed         | The result cache expires after `SEMANTIC_CACHE_TTL_SECONDS` (600). `pnpm demo:seed` bumps the cache versions itself when `REDIS_URL` is set, so this is rare.                                                                                                                                                                                                                                                            |
| The demo state was changed during a rehearsal        | `pnpm demo:seed` again: entity types, parsers, definitions and pages are reset to the demo documents; records already present are kept. Sources are matched by name and left as they are (a changed schedule stays); delete a source in the console to have the seed recreate it.                                                                                                                                        |
| Need a clean slate                                   | `docker compose down -v`, then `pnpm demo`.                                                                                                                                                                                                                                                                                                                                                                              |
| A port is taken                                      | Change `WEB_PORT`, `API_PORT`, `DEMO_SERVER_PORT` or the `*_PORT` values in `.env` and restart.                                                                                                                                                                                                                                                                                                                          |
| REST stand-in should stop changing                   | Start it with `DEMO_SERVER_MUTATE=0` (or omit `--mutate`); totals then stay fixed at 400 movements.                                                                                                                                                                                                                                                                                                                      |
| Something in the browser looks cached                | Use a private window; sessions are host-only cookies per tenant host.                                                                                                                                                                                                                                                                                                                                                    |

## 7. Gate 2 evidence

`pnpm gate:02` (`e2e/gate-02.run.ts`) replays sections 4 and 4a of this script against a fresh environment: it tears the compose stack down (keep it with `--keep-data`), migrates and seeds, runs `pnpm demo:seed`, starts the REST stand-in with `--mutate`, then runs `e2e/gate-02.spec.ts` on one worker and writes screenshots, counts, the scheduler check, the cross-tenant checks and the compiled SQL of every widget query into `docs/specs/evidence/02/` (`README.md`, `query-log.md`). A person reviews that folder and ticks Gate 2 in `PROGRESS.md`. Plain `pnpm test:e2e` runs the same spec without rewriting the committed evidence.

## 7c. Gate 4 evidence

`pnpm gate:04` (`e2e/gate-04.run.ts`) replays section 4c against a fresh environment: it tears the compose stack down (keep it with `--keep-data`), migrates and seeds, runs `pnpm demo:seed`, then runs `e2e/gate-04.spec.ts` on one worker. No REST stand-in is needed. The spec builds the page as section 4c does under the key `cash_overview_<run>` (a fresh suffix each run; pages and menu entries of earlier runs are removed first, so it can be rerun on kept data), then checks the stored document against `pageSchema` and for SQL, has the Viewer open and filter it, checks that the Viewer is refused the builder and the configuration API and that tenant A cannot see the page, and scans the UI source tree for SQL. It writes into `docs/specs/evidence/04/`: a screenshot of each step, `page-document.json` (the published document), `query-log.md` (the SQL the API compiled for each widget's query and for every query the portal sent while the Viewer filtered) and `README.md` (steps, layout changes, document checks, refusals). A person reviews that folder and ticks Gate 4 in `PROGRESS.md`. Plain `pnpm test:e2e` runs the same spec without rewriting the committed evidence.

## 8. What is not in the demo yet

Each increment's spec lists what comes after its demo track ("After the demo"). In short:

- **Structured ingestion (Spec 02):** T2.12 per-tenant data keys and key rotation; T2.13 MySQL and SQL Server dialects; T2.14 Excel from a watched object-storage prefix; T2.15 run failure classification, backoff, health history and alerts; T2.16 schema drift detection; T2.17 Google Sheets incremental strategy; T2.19 admin forms beyond the demo path. There is no screen yet to set a tenant's reporting currency or edit rate tables; the demo seed sets GBP with EUR rates, and a tenant without them sees totals split by currency.
- **Unstructured ingestion (Spec 03):** T3.7 PDFs from a watched prefix; T3.8 large documents split by page ranges; T3.9 Gmail and T3.10 WhatsApp sources; T3.11 webhook and file-drop triggers; T3.12 review queue bulk actions and assignment; T3.13 scanned pages for providers without native PDF reading (on Groq, scanned pages go to review).
- **Dashboard builder (Spec 04):** T4.5 drill-down; T4.6 saved reports; T4.7 CSV and Excel exports; T4.8 pie chart and date presets; T4.9 version history with rollback in the builder; T4.10 page templates.
- **Admin console and onboarding (Spec 05):** T5.5 invitations with email verification; T5.6 Google sign-in; T5.7 password reset; T5.8 ingestion monitoring in the portal; T5.9 admin forms beyond the onboarding path; T5.10 tenant settings and suspension.
- **Modules and AI configuration (Spec 06):** T6.8 module versions and upgrades; T6.9 module settings forms; T6.10 AI generation of menus and saved reports; T6.11 multi-turn refinement of a proposal; T6.12 the first real customer module, once the pilot tenants are named.
