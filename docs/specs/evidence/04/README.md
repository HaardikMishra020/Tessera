# Spec 04 gate evidence

Produced by `pnpm gate:04` (`e2e/gate-04.spec.ts`) on 2026-12-18 at 2026-12-18T15:11:39.590Z.

| | |
| --- | --- |
| Result | every step passed |
| Commit | `326d47abe8168d146b83e4828c1ea34806776464` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; tenant `demo` from `pnpm demo:seed`; Chromium 1440x900 |
| Hosts | demo `http://demo.localhost:3000`, tenant A `http://tenant-a.localhost:3000` |
| Page | `cash_overview_mxt4m6h2` "Cash overview", draft version 1, published version 1 |
| Scenario | docs/specs/04-dashboard-builder.md, section 2 |
| Earlier runs removed first | none |

The administrator built the page in the visual builder only: the palette, pointer drags, the keyboard, the inspector's query builder and options form, and page settings. The JSON view was opened once to show that it holds the same document and that an edit there round-trips into the canvas (step 5); everything the gate asks for was done before it.

## Steps

1. **A blank page in the builder** ([01-blank-canvas.png](./01-blank-canvas.png))
   - Signed in as admin@demo.local on http://demo.localhost:3000; Pages → "New page from blank" with key `cash_overview_mxt4m6h2` and title "Cash overview".
   - The palette offers 6 widget types from the registry, each with its name and description; the 12-column canvas is empty.
2. **KPI card: total amount** ([02-kpi-card.png](./02-kpi-card.png))
   - Palette → KPI card; inspector → Metric `total_amount` (offered from `GET /semantic/catalog`); title "Total amount". The canvas renders the live value at once.
3. **Line chart: total amount by month** ([03-line-chart.png](./03-line-chart.png))
   - Palette → Line chart; Metrics `total_amount`; Time dimension `transaction.occurred_at`, grain month, 2025-12-01 to 2027-01-01; option "show dots" ticked in the form generated from the widget's options schema.
4. **Bar chart: records by category, top 5** ([04-bar-chart.png](./04-bar-chart.png))
   - Palette → Bar chart; Metrics `record_count`; Group by `transaction.category`; sort `record_count` descending; limit 5; orientation horizontal from the options form. 5 bars on the canvas.
5. **Table: total amount by region** ([05-table.png](./05-table.png))
   - Palette → Table; Metrics `total_amount`; Group by `party.region`, a field of the `party` the transaction references, offered by the catalog through the relation.
6. **Pointer drag moves a widget; others make room** ([06-layout-drag.png](./06-layout-drag.png))
   - Dragged the table by its handle -6 columns and 0 rows into the bar chart's cell; the table keeps the cell and the bar chart is pushed down to column 1, row 10, 6 by 4.
7. **Undo restores the layout before the drag** ([07-layout-undo.png](./07-layout-undo.png))
   - Undo: table back at column 7, row 5, 6 by 5, bar chart back at column 1, row 5, 6 by 4; one drag is one undo step.
8. **Final layout** ([08-layout-final.png](./08-layout-final.png))
   - KPI card beside the widened line chart on the first band; table and bar chart side by side below: column 1, row 1, 3 by 4; column 4, row 1, 9 by 4; column 7, row 5, 6 by 4; column 1, row 5, 6 by 5.
   - Every move and resize snapped to whole cells; nothing overflows the 12 columns.
9. **Page filters and the live preview** ([09-filters-preview.png](./09-filters-preview.png))
   - Page settings → Add page filter twice: `transaction.category` as "Choose several values" (label Category) and `transaction.occurred_at` as "Date range" (label Period).
   - The canvas above is the live preview through `POST /semantic/query`: KPI £2,305,132.69, a line by month, 5 bars, the region table; no widget in a placeholder or error state.
10. **The preview filtered by a category** ([10-preview-filtered.png](./10-preview-filtered.png))
   - Category = rent in the preview's filter bar: KPI £507,430.22 (was £2,305,132.69), 1 bar (was 5). The preview filter is not part of the document.
11. **The JSON view of the same document** ([11-json-edit.png](./11-json-edit.png))
   - Edit JSON shows the document the canvas holds (compared field by field). The KPI title and the page description are changed as text.
12. **The edit is on the visual canvas** ([12-json-applied.png](./12-json-applied.png))
   - After "Apply to the canvas" the KPI card shows "Total amount, all periods" and its inspector title field holds it; page settings show the new description. Undo removed the edit in one step and redo brought it back.
13. **Saved and published** ([13-published.png](./13-published.png))
   - Save → "Saved draft version 1."; the address became `/admin/pages/cash_overview_mxt4m6h2/build`. Publish → "Published version 1. Open it in the portal".
14. **Add the page to the menu** ([14-menu-dialog.png](./14-menu-dialog.png))
   - Label "Cash overview", position "After Overview" in menu `main`.
15. **The Viewer opens the page from the menu** ([15-viewer-page.png](./15-viewer-page.png))
   - Signed in as viewer@demo.local on http://demo.localhost:3000; menu entry "Cash overview" → `/cash_overview_mxt4m6h2`. KPI £2,305,132.69; line by month; 5 bars; 4 region rows; no widget in an error state. The description set through the JSON view shows under the title.
16. **Category filter re-queries in place** ([16-viewer-category.png](./16-viewer-category.png))
   - Category = rent: KPI £507,430.22 (was £2,305,132.69), 1 bar (was 5), 4 region rows; URL carries `f.transaction.category=rent`.
17. **Date range narrows every widget** ([17-viewer-period.png](./17-viewer-period.png))
   - Period 2026-03-01 to 2026-05-31 with the category kept: KPI £112,125.16; URL carries `d.transaction.occurred_at=2026-03-01..2026-05-31`; the window marker set before the first filter change survived, so no navigation happened.
18. **The Viewer is refused the builder** ([18-viewer-refused.png](./18-viewer-refused.png))
   - viewer@demo.local opening `/admin/pages/cash_overview_mxt4m6h2/build` gets the standard refusal naming `pages.edit`.

## Layout changes

- Placed by the palette (first free cell, default size): column 1, row 1, 3 by 2; column 4, row 1, 6 by 4; column 1, row 5, 6 by 4; column 7, row 5, 6 by 5.
- Pointer: dragged the line chart's corner three columns right → column 4, row 1, 9 by 4.
- Keyboard: shift and arrow down 2 times on the KPI card's handle → column 1, row 1, 3 by 4.
- Pointer: dragged the table onto the bar chart's cell → table column 1, row 5, 6 by 5; bar chart pushed down to column 1, row 10, 6 by 4.
- Undo restored both widgets; redo repeated the drag.
- Keyboard: arrow right 6 and arrow up 5 times on the bar chart's handle → column 7, row 5, 6 by 4.
- Final layout: column 1, row 1, 3 by 4; column 4, row 1, 9 by 4; column 7, row 5, 6 by 4; column 1, row 5, 6 by 5 (KPI card, line chart, bar chart, table).

Positions are read from the canvas cells' `data-x`, `data-y`, `data-w` and `data-h` after each action and compared with the expected cells; the stored document carries the same placements.

## Stored page document

[page-document.json](./page-document.json) is the published document as `GET /api/v1/config/pages/cash_overview_mxt4m6h2` returned it.

- `pageSchema.safeParse` (from `@tessera/schemas`): passed.
- SQL keywords searched for in the document (SELECT, FROM <table>, INSERT INTO, JOIN, GROUP BY, a key named sql): none found.
- Widgets: `kpi_card` at column 1, row 1, 3 by 4 (metrics total_amount); `line_chart` at column 4, row 1, 9 by 4 (metrics total_amount, per month, 2025-12-01 to 2027-01-01); `bar_chart` at column 7, row 5, 6 by 4 (metrics record_count, by transaction.category); `table` at column 1, row 5, 6 by 5 (metrics total_amount, by party.region).
- Page filters: `transaction.category` in "Category"; `transaction.occurred_at` date_range "Period".

## Refusals and isolation

| Check | Status | Response |
| --- | --- | --- |
| Viewer opens `/admin/pages/cash_overview_mxt4m6h2/build` in the browser | 200 | `This section needs the permission pages.edit.` |
| Viewer: PUT /config/pages/cash_overview_mxt4m6h2 (save a draft) | 403 | `{"error":"forbidden","message":"Missing permission pages.edit","details":{"permission":"pages.edit","tenantId":"21a2fd65-6142-4caf-8f0d-11988f808f3d"}}` |
| Viewer: POST /config/pages/cash_overview_mxt4m6h2/publish | 403 | `{"error":"forbidden","message":"Missing permission pages.publish","details":{"permission":"pages.publish","tenantId":"21a2fd65-6142-4caf-8f0d-11988f808f3d"}}` |
| Viewer: DELETE /config/pages/cash_overview_mxt4m6h2 | 403 | `{"error":"forbidden","message":"Missing permission pages.edit","details":{"permission":"pages.edit","tenantId":"21a2fd65-6142-4caf-8f0d-11988f808f3d"}}` |
| Tenant A's administrator: GET /config/pages/cash_overview_mxt4m6h2 | 404 | `{"error":"not_found","message":"Published page cash_overview_mxt4m6h2 not found","details":{"what":"Published page","id":"cash_overview_mxt4m6h2"}}` |

## Semantic queries

The SQL the API compiled for each widget's stored query, and for every query the portal sent while the Viewer filtered the page, is in [query-log.md](./query-log.md), together with the SQL scan of the UI source tree.

## Decisions a reviewer should know

- The gate names the page `cash_overview`; each run uses `cash_overview_<run>` so the gate can run again on the same database without colliding with an earlier run, whose page and menu entry it removes first.
- The page filters were added in page settings; trying the category filter in the builder's preview does not change the document.
- The line chart is given the demo documents' time range (2025-12-01 to 2027-01-01) so it covers the seeded data whatever the date of the run.

A person reviews this folder and ticks **Gate 4 passed** in `PROGRESS.md`; the test never does.
