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

## 8. What is not in the demo yet

Each increment's spec lists what comes after its demo track ("After the demo"). In short:

- **Structured ingestion (Spec 02):** T2.12 per-tenant data keys and key rotation; T2.13 MySQL and SQL Server dialects; T2.14 Excel from a watched object-storage prefix; T2.15 run failure classification, backoff, health history and alerts; T2.16 schema drift detection; T2.17 Google Sheets incremental strategy; T2.19 admin forms beyond the demo path. There is no screen yet to set a tenant's reporting currency or edit rate tables; the demo seed sets GBP with EUR rates, and a tenant without them sees totals split by currency.
- **Unstructured ingestion (Spec 03):** T3.7 PDFs from a watched prefix; T3.8 large documents split by page ranges; T3.9 Gmail and T3.10 WhatsApp sources; T3.11 webhook and file-drop triggers; T3.12 review queue bulk actions and assignment; T3.13 scanned pages for providers without native PDF reading (on Groq, scanned pages go to review).
- **Dashboard builder (Spec 04):** T4.5 drill-down; T4.6 saved reports; T4.7 CSV and Excel exports; T4.8 pie chart and date presets; T4.9 version history with rollback in the builder; T4.10 page templates.
- **Admin console and onboarding (Spec 05):** T5.5 invitations with email verification; T5.6 Google sign-in; T5.7 password reset; T5.8 ingestion monitoring in the portal; T5.9 admin forms beyond the onboarding path; T5.10 tenant settings and suspension.
- **Modules and AI configuration (Spec 06):** T6.8 module versions and upgrades; T6.9 module settings forms; T6.10 AI generation of menus and saved reports; T6.11 multi-turn refinement of a proposal; T6.12 the first real customer module, once the pilot tenants are named.
