# Spec 01 gate evidence

Produced by `pnpm gate:01` (`e2e/gate-01.spec.ts`) on 2026-12-18 at 2026-12-18T10:07:08.680Z.

| | |
| --- | --- |
| Result | every step passed |
| Commit | `da83a41bd62fde5e46ca1c6691586d80daeb00f0` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; Chromium 1280x800 |
| Hosts | admin `http://admin.localhost:3000`, tenant A `http://tenant-a.localhost:3000`, tenant B `http://tenant-b.localhost:3000` |
| Scenario | docs/specs/01-metadata-core.md, section 2 |

## Steps

1. **Platform administrator acts on tenant A** ([01-admin-act-as.png](./01-admin-act-as.png))
   - Signed in as admin@tessera.local on http://admin.localhost:3000; both seeded tenants listed; acting on tenant-a.
2. **Entity type transaction from its archetype** ([02-entity-type-transaction.png](./02-entity-type-transaction.png))
   - party created; item created (the archetype references it); transaction created.
   - Fields kept from the archetype: reference (natural key), occurred_at (date), amount (money), counterparty (reference to party), item, quantity, category, status.
3. **Counterparties uploaded and parsed** ([03-party-upload.png](./03-party-upload.png))
   - fixtures/parties.csv: Alpha Ltd, Beta GmbH, Delta Inc, Epsilon BV, Gamma SA, Zeta AB, mapped to the party type's natural key `identifier`.
   - Replay run: status succeeded, raw 6, written 6, merged 0, rejected 0.
4. **Transaction mapping previewed** ([04-transaction-mapping-preview.png](./04-transaction-mapping-preview.png))
   - Mapping: Reference → reference, Date → occurred_at, Amount → amount, Counterparty → counterparty, Category → category.
   - Amount and Currency are joined with `concat` so money normalisation keeps each row's currency.
   - 50 rows previewed from the latest upload.
5. **Transaction upload parsed by the worker** ([05-transaction-runs.png](./05-transaction-runs.png))
   - fixtures/transactions-500.csv: 535 rows, 520 distinct references, 15 verbatim duplicates, 8 bad dates.
   - Upload run: 535 rows read, 15 verbatim duplicate rows collapsed, 520 raw records.
   - Replay run: status succeeded, raw 520, written 512, merged 0, rejected 8. Every rejection names the `parse_date` failure.
6. **Metric and dimension defined** ([06-semantic-definitions.png](./06-semantic-definitions.png))
   - Metric `total_amount`: sum of transaction.amount, money format. Dimension `transaction.category`: transaction.category.
   - Both through the admin semantic screens (create on a fresh environment, save on a re-run).
7. **Page published from the admin console** ([07-page-published.png](./07-page-published.png))
   - Page `gate_overview`: kpi_card (total_amount), horizontal bar_chart (total_amount by transaction.category), table (total_amount by transaction.category), page filter `in` on transaction.category.
8. **Menu published with the page entry** ([08-menu-published.png](./08-menu-published.png))
   - Menu `main` carries "Gate overview" → gate_overview; other items already in the menu were kept.
9. **Viewer opens the published page on tenant-a** ([09-portal-page.png](./09-portal-page.png))
   - Signed in as viewer@tenant-a.local on http://tenant-a.localhost:3000. KPI £1,312,141.17; 5 bars; 5 table rows; no widget in an error state.
10. **Category filter re-queries without a reload** ([10-portal-filtered.png](./10-portal-filtered.png))
   - Filter Category = rent: KPI £278,799.74, 1 table row, 1 bar; URL carries `f.transaction.category=rent`; the window marker set before the change survived, so no navigation happened.
11. **Tenant B's Tenant Admin is refused tenant A's page** ([11-tenant-b-refused.png](./11-tenant-b-refused.png))
   - Signed in as admin@tenant-b.local on http://tenant-b.localhost:3000: the page is 404 in the portal; the API answers 404 for the page, the entity type and its records, and 400 unknown_metric for a query naming total_amount.

## Record counts

Expected values are computed from the fixture by the test itself (`readFixtureExpectations`), not hard-coded.

| Fixture `transactions-500.csv` | |
| --- | --- |
| Rows in the file | 535 |
| Distinct references | 520 |
| Verbatim duplicate rows (collapse into one raw record each at upload) | 15 |
| Rows with a date that is not `dd/MM/yyyy` (rejected) | 8 |
| Raw records expected | 520 |
| Typed records expected (written on a fresh environment, merged on a re-run) | 512 |

| Run | Status | Raw records | Written | Merged | Rejected |
| --- | --- | --- | --- | --- | --- |
| party replay (`parties.csv`, 6 counterparties) | succeeded | 6 | 6 | 0 | 0 |
| transaction replay (`transactions-500.csv`) | succeeded | 520 | 512 | 0 | 8 |

## Cross-tenant checks (tenant B's Tenant Admin)

| Check | Status | Response |
| --- | --- | --- |
| GET /config/pages/gate_overview (tenant A's published page) | 404 | `{"error":"not_found","message":"Published page gate_overview not found","details":{"what":"Published page","id":"gate_overview"}}` |
| GET /entity-types/transaction (tenant A's entity type) | 404 | `{"error":"not_found","message":"Entity type transaction not found","details":{"what":"Entity type","id":"transaction"}}` |
| GET /entity-types/transaction/records (tenant A's records) | 404 | `{"error":"not_found","message":"Entity type transaction not found","details":{"what":"Entity type","id":"transaction"}}` |
| POST /semantic/query naming total_amount (tenant A's metric) | 400 | `{"error":"validation_failed","message":"unknown metric \"total_amount\"","details":{"issues":[{"path":"unknown_metric","message":"unknown metric \"total_amount\` |
| Portal http://tenant-b.localhost:3000/gate_overview in the browser | 404 | `Not found page, no widgets` |

## Semantic queries

Every query the widgets issued and the SQL the API ran for it is in [query-log.md](./query-log.md), together with the result of the SQL scan of the UI source tree.

## Decisions a reviewer should know

- Everything in the scenario went through the admin console screens; the API was used only to read back run status (the console shows it after a reload, polling is easier against the API with the same session) and the current `main` menu draft before adding the page to it through the menu screen.
- The transaction archetype keeps its fields `item`, `quantity` and `status`, which the fixture does not fill; the gate names date, amount, counterparty and category, and those are mapped.
- Amount and Currency are two columns feeding one money field: the mapping joins them with `concat` and money normalisation reads the ISO code from the text, so GBP and EUR rows keep their currency. The metric sums the amounts regardless of currency and formats as GBP; currency conversion is outside Spec 01.

A person reviews this folder and ticks **Gate 1 passed** in `PROGRESS.md`; the test never does.
