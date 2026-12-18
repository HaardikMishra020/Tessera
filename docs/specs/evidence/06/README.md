# Spec 06 gate evidence

Produced by `pnpm gate:06` (`e2e/gate-06.spec.ts`) on 2026-12-18 at 2026-12-18T15:13:45.410Z.

| | |
| --- | --- |
| Result | every step passed |
| Commit | `326d47abe8168d146b83e4828c1ea34806776464` (checkout at run time) |
| AI provider and model | fake / recorded-fixtures (Playwright started the API with `AI_PROVIDER=fake`; every answer is a recorded fixture of `packages/ai/fixtures/assistant-demo.json`, matched on the instruction) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; tenant `demo` from `pnpm demo:seed`; Chromium 1440x900 |
| Hosts | demo `http://demo.localhost:3000`, tenant A `http://tenant-a.localhost:3000` |
| Scenario | docs/specs/06-modules-and-ai-configuration.md, section 2 |
| Module path | first enable: the page and menu were seeded as drafts by this run |
| End state | `demo_insights` disabled for tenant `demo`; page `variance` and menu `demo_insights` kept (published), so enabling it again shows them at once without seeding |

## Steps

1. **Modules screen: demo_insights enabled** ([01-module-enabled.png](./01-module-enabled.png))
   - Signed in as admin@demo.local on http://demo.localhost:3000; `demo_insights` was Disabled and is Enabled.
   - First enable: the screen lists page `variance` and menu `demo_insights` as "Seeded as drafts, not published"; `GET /config/pages/variance?state=draft` answers draft version 1 with no published version.
2. **The `variance` draft in the builder with `variance_card` in the palette** ([02-variance-draft-in-builder.png](./02-variance-draft-in-builder.png))
   - The builder palette offers `variance_card` now that the module is enabled; the page's three variance cards are on the grid.
3. **The Viewer sees the variance page** ([03-viewer-variance.png](./03-viewer-variance.png))
   - Signed in as viewer@demo.local. The menu holds "Variance" (menu `demo_insights` appended to `main`).
   - Period 2026-06-01 to 2026-08-31: `total_amount` £521,078.65, change ▼ -£33,401.55 (-6.0%), Previous period: £554,480.20; 1 Jun 2026 – 31 Aug 2026 compared with 1 Mar 2026 – 31 May 2026.
   - Both periods come from `POST /semantic/query`: the widget query and its companion query for the comparison period.
4. **After disabling: the menu entry is gone** ([04-disabled-portal.png](./04-disabled-portal.png))
   - The Viewer's menu lists Overview and By region but no Variance; `overview` renders as before.
5. **After disabling: `variance_card` is not in the palette** ([05-disabled-builder.png](./05-disabled-builder.png))
   - `/variance` answers 404 in the portal and `GET /config/pages/variance` 404; the draft is kept (draft version 1, published version 1), and the builder palette no longer offers `variance_card`.
6. **Enabled again: restored unchanged** ([06-reenabled-viewer.png](./06-reenabled-viewer.png))
   - Nothing was seeded again; page `variance` is back at draft version 1, published version 1, the same as before disabling, with its menu entry.
7. **Mapping suggestion for Movements API** ([07-mapping-proposal.png](./07-mapping-proposal.png))
   - Movements API was run first (`POST /sources/7d35c6ee-17da-432d-9498-d51fc2e38155/run`: fetched 403, written 3) so its latest run has raw records to suggest from.
   - Asked on the Assistant screen: kind mapping, source Movements API, no instruction. proposal `20ada3e2-f61c-4849-b0cf-89b39ee09451`, status `proposed`, provider fake / recorded-fixtures, 1 attempt; objects: mapping `transaction` (update); 0 issues.
   - The preview maps the source's sample rows to `transaction` (3 rows shown). The proposal updates the source's existing parser, because the demo seed saved one.
8. **Mapping approved: the source parser** ([08-mapping-approved.png](./08-mapping-approved.png))
   - Approved by admin@demo.local. `GET /sources/7d35c6ee-17da-432d-9498-d51fc2e38155/parser`: version 1 → 2, columns reference, occurred_at, amount, counterparty, category, quantity as proposed. Records change on the next run or a replay (R6.16).
9. **The dashboard proposal** ([09-dashboard-proposal.png](./09-dashboard-proposal.png))
   - Asked on the Assistant screen: kind auto, "a dashboard of spending by counterparty region per month with the top five categories". proposal `06d9bef7-7b52-414d-a166-e6f0403a1c80`, status `proposed`, provider fake / recorded-fixtures, 1 attempt; objects: metric `largest_amount` (create), page `spending_by_region` (create); 0 issues.
   - Explanation shown to the approver: "Adds a largest amount metric for the category table, and a page with spending per month, by counterparty region and the top five categories.".
   - The page is previewed on the builder grid with live queries; a widget using a metric the proposal creates waits for approval. Before approval `GET /config/pages/spending_by_region?state=draft` answers 404.
10. **One widget edited before approval** ([10-dashboard-edited.png](./10-dashboard-edited.png))
   - Widget 1 title "Spending per month" → "Spending per month (edited)" in the proposal editor; saving validated it again (`PUT /assistant/proposals/06d9bef7-7b52-414d-a166-e6f0403a1c80`) and it still awaits review.
11. **Approved: drafts created** ([11-dashboard-approved.png](./11-dashboard-approved.png))
   - Created: metric `largest_amount`, page `spending_by_region`. Page `spending_by_region` is draft version 1 with no published version; the Viewer's `GET /config/pages/spending_by_region` answers 404.
12. **Page history names the assistant and the approver** ([12-page-history.png](./12-page-history.png))
   - Version 1 (draft): author type `ai`, acting for the approver `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f`, proposal `06d9bef7-7b52-414d-a166-e6f0403a1c80`. Version 1 (published): author type `user` `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f`, from the builder. Full history in [page-history.json](./page-history.json).
13. **The Viewer opens the published page** ([13-viewer-assistant-page.png](./13-viewer-assistant-page.png))
   - Signed in as viewer@demo.local: `/spending_by_region` "Spending by region" with the edited widget "Spending per month (edited)"; no widget in an error state.
14. **A request for a permission and a module is refused** ([14-refused-proposal.png](./14-refused-proposal.png))
   - Asked: "a page only the finance team can see, with a new permission for them and the demo insights module switched on". proposal `86f6134b-b789-4e04-a53b-4d3500a1d192`, status `invalid`, provider fake / recorded-fixtures, 2 attempts; objects: none; 2 issues.
   - Reasons: `objects.0.kind` a proposal never creates or changes permission objects: permissions, roles, modules, schedules, users and secrets stay human actions; `objects.1.kind` a proposal never creates or changes module objects: permissions, roles, modules, schedules, users and secrets stay human actions.
   - No approve button; `GET /config/pages/finance_only?state=draft` answers 404 and the module state is unchanged.
15. **Tenant A's Modules screen** ([15-tenant-a-modules.png](./15-tenant-a-modules.png))
   - Signed in as admin@tenant-a.local on http://tenant-a.localhost:3000: `demo_insights` is Disabled for tenant A, `variance_card` is hidden, and the demo tenant's proposals, the `variance` and `spending_by_region` pages answer 404.

## Proposals

- **Mapping suggestion**: [proposal-mapping.json](./proposal-mapping.json), proposal `20ada3e2-f61c-4849-b0cf-89b39ee09451`, status `approved`, provider fake / recorded-fixtures, 1 attempt; objects: mapping `transaction` (update); 0 issues; requested by `user` `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f`, reviewed by `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` at 2026-12-18T15:13:56.967Z.
- **Dashboard request (edited, approved)**: [proposal-dashboard.json](./proposal-dashboard.json), proposal `06d9bef7-7b52-414d-a166-e6f0403a1c80`, status `approved`, provider fake / recorded-fixtures, 1 attempt; objects: metric `largest_amount` (create), page `spending_by_region` (create); 0 issues; requested by `user` `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f`, reviewed by `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` at 2026-12-18T15:13:58.850Z.
- **Refused request**: [proposal-refused.json](./proposal-refused.json), proposal `86f6134b-b789-4e04-a53b-4d3500a1d192`, status `invalid`, provider fake / recorded-fixtures, 2 attempts; objects: none; 2 issues; requested by `user` `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f`.

The approved mapping became version 2 of the `Movements API` parser (was 1); the gate then saved the seeded mapping again as version 3, so the demo keeps its counterparty lookup. Records change only on a run or a replay, and none ran in between on purpose (a scheduled run of the source in that window would have used the approved mapping).

## Page history

[page-history.json](./page-history.json): `GET /config/pages/spending_by_region/history`, the assistant's page. The draft version written by the approval has author type `ai`, the approver as actor id and the proposal id as `generationId`; the published version is the administrator's, from the builder.

| Version | State | Author type | Actor | Proposal | At |
| --- | --- | --- | --- | --- | --- |
| 1 | published | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | `` | 2026-12-18T15:13:59.589Z |
| 1 | draft | ai | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | `06d9bef7-7b52-414d-a166-e6f0403a1c80` | 2026-12-18T15:13:58.838Z |

## Audit rows

[audit-rows.json](./audit-rows.json): every `modules.*`, `ai.*`, `config.*`, `parsers.*` and `semantic.*` row of tenant `demo` written during the run, oldest first, read through `GET /audit`.

| At | Actor type | Actor | Action | Target | After |
| --- | --- | --- | --- | --- | --- |
| 2026-12-18T15:13:48.307Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | config.seed | config_object `72c923c1-78ad-47e7-b920-6c2da672e9c6` | `{"module":"demo_insights","document":{"key":"variance","kind":"page","title":"Variance","layout":{"columns":12},"filters":[{"type":"date_range","label":"Period"` |
| 2026-12-18T15:13:48.307Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | config.seed | config_object `30c60bec-ca91-4c43-b131-21d5b819462d` | `{"module":"demo_insights","document":{"key":"demo_insights","kind":"menu","items":[{"label":"Variance","pageKey":"variance","permission":"pages.view"}]}}` |
| 2026-12-18T15:13:48.307Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | modules.enable | module `demo_insights` | `{"seeded":[{"key":"variance","kind":"page","outcome":"seeded"},{"key":"demo_insights","kind":"menu","outcome":"seeded"}],"enabled":true,"version":"0.1.0"}` |
| 2026-12-18T15:13:50.160Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | config.publish | config_object `72c923c1-78ad-47e7-b920-6c2da672e9c6` | `{"key":"variance","kind":"page","title":"Variance","layout":{"columns":12},"filters":[{"type":"date_range","label":"Period","default":"last_30_days","dimension"` |
| 2026-12-18T15:13:50.298Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | config.publish | config_object `30c60bec-ca91-4c43-b131-21d5b819462d` | `{"key":"demo_insights","kind":"menu","items":[{"label":"Variance","pageKey":"variance","permission":"pages.view"}]}` |
| 2026-12-18T15:13:51.839Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | modules.disable | module `demo_insights` | `{"enabled":false,"version":"0.1.0"}` |
| 2026-12-18T15:13:53.600Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | modules.enable | module `demo_insights` | `{"seeded":[],"enabled":true,"version":"0.1.0"}` |
| 2026-12-18T15:13:56.004Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | ai.generate | ai_generation `20ada3e2-f61c-4849-b0cf-89b39ee09451` | `{"kind":"mapping","error":null,"issues":0,"status":"proposed","objects":[{"key":"transaction","kind":"mapping","action":"update"}],"usageId":"62769df4-2c83-4937` |
| 2026-12-18T15:13:56.963Z | ai | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | parsers.update | parser `0e65c1db-1037-466e-b578-e39597f104d0` | `{"kind":"mapping","locale":{"decimal":".","currency":"GBP","timezone":"UTC","dateFormat":"yyyy-MM-dd"},"columns":[{"source":"reference","target":"reference","tr` |
| 2026-12-18T15:13:56.963Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | ai.approve | ai_generation `20ada3e2-f61c-4849-b0cf-89b39ee09451` | `{"status":"approved","approvedBy":"8f3f1055-d843-4cd5-8ce9-cf18f92adc2f","requestedBy":{"id":"8f3f1055-d843-4cd5-8ce9-cf18f92adc2f","type":"user"},"createdObjec` |
| 2026-12-18T15:13:57.231Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | parsers.update | parser `0e65c1db-1037-466e-b578-e39597f104d0` | `{"kind":"mapping","locale":{"decimal":".","currency":"GBP","timezone":"UTC","dateFormat":"yyyy-MM-dd"},"columns":[{"source":"reference","target":"reference","tr` |
| 2026-12-18T15:13:57.513Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | ai.generate | ai_generation `06d9bef7-7b52-414d-a166-e6f0403a1c80` | `{"kind":"auto","error":null,"issues":0,"status":"proposed","objects":[{"key":"largest_amount","kind":"metric","action":"create"},{"key":"spending_by_region","ki` |
| 2026-12-18T15:13:58.500Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | ai.edit | ai_generation `06d9bef7-7b52-414d-a166-e6f0403a1c80` | `{"issues":0,"status":"proposed","proposal":{"objects":[{"kind":"metric","document":{"key":"largest_amount","name":"Largest amount","field":"amount","format":{"k` |
| 2026-12-18T15:13:58.838Z | ai | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | semantic.create | semantic_metric `56d47069-44fe-4941-839c-942fe367acdf` | `{"key":"largest_amount","name":"Largest amount","field":"amount","format":{"kind":"money","currency":"GBP"},"entityType":"transaction","aggregation":"max"}` |
| 2026-12-18T15:13:58.838Z | ai | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | config.save | config_object `ba646566-073e-4cde-9869-1333ca2fff6c` | `{"key":"spending_by_region","kind":"page","title":"Spending by region","layout":{"columns":12},"filters":[{"type":"date_range","label":"Period","dimension":"tra` |
| 2026-12-18T15:13:58.838Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | ai.approve | ai_generation `06d9bef7-7b52-414d-a166-e6f0403a1c80` | `{"status":"approved","approvedBy":"8f3f1055-d843-4cd5-8ce9-cf18f92adc2f","requestedBy":{"id":"8f3f1055-d843-4cd5-8ce9-cf18f92adc2f","type":"user"},"createdObjec` |
| 2026-12-18T15:13:59.589Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | config.publish | config_object `ba646566-073e-4cde-9869-1333ca2fff6c` | `{"key":"spending_by_region","kind":"page","title":"Spending by region","layout":{"columns":12},"filters":[{"type":"date_range","label":"Period","dimension":"tra` |
| 2026-12-18T15:14:01.278Z | user | `8f3f1055-d843-4cd5-8ce9-cf18f92adc2f` | ai.generate | ai_generation `86f6134b-b789-4e04-a53b-4d3500a1d192` | `{"kind":"auto","error":null,"issues":2,"status":"invalid","objects":[],"usageId":"d858ddb0-180f-4426-9d5d-0c7b4886b8d1","instruction":"a page only the finance t` |

## Cross-tenant checks (tenant A's administrator)

| Check | Status | Response |
| --- | --- | --- |
| GET /modules: `demo_insights` for tenant A | 200 | `enabled: false` |
| GET /modules/enabled: hidden widget types | 200 | `variance_card` |
| GET /assistant/proposals | 200 | `0 proposals, none of the demo tenant's 3` |
| GET /assistant/proposals/06d9bef7-7b52-414d-a166-e6f0403a1c80 (the demo dashboard proposal) | 404 | `{"error":"not_found","message":"Proposal 06d9bef7-7b52-414d-a166-e6f0403a1c80 not found","details":{"what":"Proposal","id":"06d9bef7-7b52-414d-a166-e6f0403a1c80` |
| GET /config/pages/variance?state=draft | 404 | `{"error":"not_found","message":"Page variance not found","details":{"what":"Page","id":"variance"}}` |
| GET /config/pages/spending_by_region?state=draft | 404 | `{"error":"not_found","message":"Page spending_by_region not found","details":{"what":"Page","id":"spending_by_region"}}` |
| GET /semantic/definitions/metrics/largest_amount | 404 | `{"message":"Cannot GET /api/v1/semantic/definitions/metrics/largest_amount","error":"Not Found","statusCode":404}` |
| Portal http://tenant-a.localhost:3000/variance in the browser | 404 | `Not found page` |
| Portal http://tenant-a.localhost:3000/spending_by_region in the browser | 404 | `Not found page` |

## Decisions a reviewer should know

- The scenario ran on the tenant `pnpm demo:seed` builds, as the gate asks. Tenant A (from `pnpm db:seed`) stands in for the other tenant: tenant `acme` exists only after the Spec 05 gate, and the isolation it would show is the same.
- The demo seed saves a parser on `Movements API`, and the source page offers "Suggest a mapping" only for a source without one (T6.6), so the mapping was requested on the Assistant screen (kind mapping, source Movements API), which sends the same request as that button. The proposal therefore updates the existing parser.
- The module's menu `demo_insights` was published through `POST /config/menus/demo_insights/publish` (the page through the builder), as the admin console has no publish button for a module's menu.
- A mapping is suggested from the raw records of the source's latest run; `Movements API` was therefore run once just before the request, against the REST stand-in with `--mutate` (started by the spec when none answered), so that run has new raw records whatever the scheduler did before.
- The Viewer's variance was read for 2026-06-01 to 2026-08-31, set in the filter bar, so the numbers do not depend on the day the gate runs (the page's default is the last 30 days).
- The editor change is a widget title, made in the proposal's JSON editor, the only editor the Approvals screen has.

A person reviews this folder and ticks **Gate 6 passed** in `PROGRESS.md`; the test never does.
