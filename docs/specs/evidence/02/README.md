# Spec 02 gate evidence

Produced by `pnpm gate:02` (`e2e/gate-02.spec.ts`) on 2026-12-18 at 2026-12-18T11:44:02.397Z.

| | |
| --- | --- |
| Result | every step passed |
| Commit | `ab925a54dd726a35a05ec4b4861445679bac32ed` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; the REST stand-in (`tooling/demo-server`, `--mutate`) started by the run script; tenant `demo` from `pnpm demo:seed`; Chromium 1280x800 |
| Hosts | platform `http://admin.localhost:3000`, demo `http://demo.localhost:3000`, tenant A `http://tenant-a.localhost:3000` |
| Scenario | docs/specs/02-structured-ingestion.md, section 2 |

## Steps

1. **Platform administrator sees the tenants** ([01-platform-tenants.png](./01-platform-tenants.png))
   - Signed in as admin@tessera.local on http://admin.localhost:3000; tenants `demo`, `tenant-a` and `tenant-b` listed.
2. **Sources of the demo tenant** ([02-sources-list.png](./02-sources-list.png))
   - Signed in as admin@demo.local on http://demo.localhost:3000. 5 sources: Movements API (rest_api), Movements database (postgres), Parties API (rest_api), Uploads: party (upload), Uploads: transaction (upload).
   - Live sources after the seed's initial runs: Parties API Manual, Healthy; Movements API Every 15 min, Healthy; Movements database Every 5 min, Healthy.
3. **"Run now" on Parties API** ([03-run-parties-api.png](./03-run-parties-api.png))
   - No rows added by hand: the stand-in itself appends rows on a first-page request when started with `--mutate`.
   - Manual run `19790aaa-8c9d-4bda-80c3-83735eb2e9e4`: status succeeded, fetched 8, written 0, merged 0, rejected 0.
   - Typed `party` records: 8 before, 8 after (+0 = written by the run).
4. **"Run now" on Movements API** ([04-run-movements-api.png](./04-run-movements-api.png))
   - No rows added by hand: the stand-in itself appends rows on a first-page request when started with `--mutate`.
   - Manual run `c83c16d9-47a2-4d86-90d5-d00efbf272c8`: status succeeded, fetched 406, written 3, merged 0, rejected 0.
   - Typed `transaction` records: 1215 before, 1218 after (+3 = written by the run).
5. **"Run now" on Movements database** ([05-run-movements-database.png](./05-run-movements-database.png))
   - 5 rows added to `demo_source.movements` first (`demo_source.add_movements`), as docs/DEMO.md section 4a does.
   - Manual run `5ad7f921-ab6d-49e1-81bd-9a1f2c36c5d8`: status succeeded, fetched 5, written 5, merged 0, rejected 0.
   - Typed `transaction` records: 1218 before, 1223 after (+5 = written by the run).
6. **Viewer opens overview on demo.localhost** ([06-portal-overview.png](./06-portal-overview.png))
   - Signed in as viewer@demo.local on http://demo.localhost:3000. KPI total £2,386,897.41, records 1,223, average £1,951.67; line chart by month; 5 bars by category; 8 table rows by counterparty; no widget in an error state.
   - Every widget request went to `POST /api/v1/semantic/query` (captured below).
7. **Category filter re-queries in place** ([07-portal-filtered-category.png](./07-portal-filtered-category.png))
   - Category = rent: records 258 (was 1,223), 1 bar, 8 table rows; URL carries `f.transaction.category=rent`.
8. **Date range narrows every widget** ([08-portal-filtered-period.png](./08-portal-filtered-period.png))
   - Period 2026-03-01 to 2026-05-31 with the category kept: records 56, total £114,143.46; URL carries `d.transaction.occurred_at=2026-03-01..2026-05-31`; the window marker set before the first filter change survived, so no navigation happened.
9. **By region: grouped by a field of the referenced party** ([09-portal-by-region.png](./09-portal-by-region.png))
   - 4 bars and 4 rows by `party.region`, reached through the `counterparty` reference of `transaction`.
10. **Schedule changed from the source page** ([10-schedule-changed.png](./10-schedule-changed.png))
   - Movements database: every 5 min → every 15 min saved through `PUT /sources/:id/schedule`.
   - BullMQ job scheduler `source-f5df0e77-8469-4488-be45-392d5779cf54` on queue `ingestion` (read from redis://localhost:6380): every 300000 ms before, 900000 ms 3.0 s after the save. The worker was not restarted.
11. **Tenant A's administrator is refused the demo tenant's page** ([11-tenant-a-refused.png](./11-tenant-a-refused.png))
   - Signed in as admin@tenant-a.local on http://tenant-a.localhost:3000: `overview` is 404 in the portal; the API lists none of the demo sources and answers 404 for a demo source, its runs and the page, and 400 for a query naming the demo definitions.

## Sources

| Source | Connector | Schedule | Health | Status |
| --- | --- | --- | --- | --- |
| Movements API | rest_api | interval every 15 min | healthy | active |
| Movements database | postgres | interval every 5 min | healthy | active |
| Parties API | rest_api | manual | healthy | active |
| Uploads: party | upload | manual | unknown | active |
| Uploads: transaction | upload | manual | unknown | active |

## "Run now" and lineage

Each source was run once from its page. The run row is read back from `GET /sources/:id/runs` and the typed record count of the mapped entity type from `GET /entity-types/:key/records` before and after; the difference equals the run's written count, so the records the run history reports are the records that appeared. No API route exposes the `record_sources` lineage rows directly yet (the `PgRecordStore` writes them with every typed record); the evidence therefore rests on the run history's counts and the record totals.

| Source | Connector | Rows added first | Trigger | Status | Fetched | Written | Merged | Rejected | Typed records |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Parties API | rest_api | 0 | manual | succeeded | 8 | 0 | 0 | 0 | 8 → 8 (`party`) |
| Movements API | rest_api | 0 | manual | succeeded | 406 | 3 | 0 | 0 | 1215 → 1218 (`transaction`) |
| Movements database | postgres | 5 | manual | succeeded | 5 | 5 | 0 | 0 | 1218 → 1223 (`transaction`) |

Fetched counts: the stand-in holds 8 parties, so `Parties API` fetches 8 and writes nothing new; `Movements API` fetches everything the stand-in holds plus the 3 rows it appends on the run's own first-page request under `--mutate` (400 fixture rows plus 3 per first-page request so far), of which only the newest 3 are new raw records; `Movements database` fetches exactly the rows added to `demo_source.movements` before the run, through its `updated_at` cursor. BullMQ runs the first iteration of a new job scheduler at once, so the worker's start produced one schedule-triggered run of each interval source before the buttons were pressed (that is why `Movements API` can show more than 403), and a scheduled run that lands in the same window as a manual one is listed with it. On a repeated run against kept data the stand-in's appended rows may already be known, so written can be 0 for `Movements API`.

## Schedule change without restart

`Movements database` was changed from every 5 min to every 15 min on its page (`PUT /sources/:id/schedule`, which publishes `sources.changed`). The BullMQ job scheduler `source-f5df0e77-8469-4488-be45-392d5779cf54` on queue `ingestion` was read directly from Redis: `every` 300000 ms before the change, 900000 ms 3.0 s after the save (limit 70 s, R2.7 says within a minute). The schedule was then restored to every 5 min, which the scheduler reflected after 5.1 s. The worker process ran throughout.

## Cross-tenant checks (tenant A's administrator)

| Check | Status | Response |
| --- | --- | --- |
| GET /sources (tenant A sees only its own) | 200 | `0 sources, none of the demo tenant's 5: (none)` |
| GET /sources/09be8302-6220-4a4f-9a46-7c118c4fb4b8 (demo's Movements API) | 404 | `{"error":"not_found","message":"Data source 09be8302-6220-4a4f-9a46-7c118c4fb4b8 not found","details":{"what":"Data source","id":"09be8302-6220-4a4f-9a46-7c118c` |
| GET /sources/09be8302-6220-4a4f-9a46-7c118c4fb4b8/runs (its run history) | 404 | `{"error":"not_found","message":"Data source 09be8302-6220-4a4f-9a46-7c118c4fb4b8 not found","details":{"what":"Data source","id":"09be8302-6220-4a4f-9a46-7c118c` |
| POST /semantic/query naming total_amount by party.region (demo definitions) | 400 | `{"error":"validation_failed","message":"unknown metric \"total_amount\"","details":{"issues":[{"path":"unknown_metric","message":"unknown metric \"total_amount\` |
| GET /config/pages/overview (demo's published page) | 404 | `{"error":"not_found","message":"Published page overview not found","details":{"what":"Published page","id":"overview"}}` |
| Portal http://tenant-a.localhost:3000/overview in the browser | 404 | `Not found page, no widgets` |

## Semantic queries

Every query the widgets issued on `overview` and `by_region` and the SQL the API ran for it is in [query-log.md](./query-log.md), together with the result of the SQL scan of the UI source tree.

## Decisions a reviewer should know

- The scenario ran on the tenant `pnpm demo:seed` builds, as the gate asks ("on the demo environment"); the seed's initial runs are what the sources list shows as Healthy before any button is pressed. The REST stand-in is started by the run script after the seed, as `pnpm demo` does, so the first "Run now" on `Movements API` is the first request that triggers a mutation.
- `DEMO_SHEET_URL` was empty, so the parties source is the REST stand-in (`Parties API`), as the gate allows.
- The scheduler check reads BullMQ's job schedulers from Redis with the same `Queue('ingestion')` the worker uses, rather than waiting for a schedule-triggered run, because a 5-minute interval would make the gate slower than the evidence is worth; the scheduler's `every` is what the worker acts on.
- The typed record counts come from the admin's `GET /entity-types/:key/records` total, not from SQL.

A person reviews this folder and ticks **Gate 2 passed** in `PROGRESS.md`; the test never does.
