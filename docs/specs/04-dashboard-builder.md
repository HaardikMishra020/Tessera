# Spec 04: Dashboard and report builder

Status: Approved
Owner: Product owner
Approved on: 2026-12-18 (the product owner asked to start development with the proposed defaults)
Architecture sections: Configuration-driven UI (pages, widgets, dynamic filters, saved reports, versioning and publishing); Semantic layer and query engine (query request, drill-down); Core data model (config_objects, exports); MVP build order (increment 4).

## 1. Goal

When this increment is done an administrator builds a dashboard without engineering help: picks widgets from the registry, places and sizes them on the grid, builds each widget's semantic query by choosing metrics, dimensions, time grain, filters and sort from the tenant's definitions, sets display options from a form generated from the widget's options schema, adds page filters, previews the page with live data, and publishes it to the portal menu. The JSON document stays available for experts and is still the only thing stored. After the demo the increment adds drill-down, saved reports, exports and more widget types.

The demo track (T4.1 to T4.4) holds the page builder, selected by the product owner on 2026-12-18; the rest of the increment is after the demo (T4.5 onwards).

## 2. Gate

On the demo environment, signed in as the `demo` tenant's administrator with no JSON editing: create page `cash_overview`; add a KPI card (metric `total_amount`), a line chart (`total_amount` by month of `transaction.occurred_at`), a bar chart (`record_count` by `transaction.category`, sorted descending, top 5) and a table (`total_amount` by `party.region`); resize and move them; add a category filter and a date-range filter; preview with live data; publish; add it to the menu. A Viewer then opens it on `demo.localhost` and filters it. The stored page document validates against `pageSchema` and holds no SQL. (Increment gate in `PROGRESS.md`: "an administrator builds and publishes a dashboard with no engineering help.")

## 3. Scope

In scope (demo track):

- Builder route for a page draft: palette, 12-column grid canvas with drag to move and handles to resize, widget inspector, page settings (title, description, permission, filters), live preview, save draft, publish, JSON view.
- Query builder over the semantic definitions the tenant has (metrics, dimensions, relations, time dimension and grain, filters, sort, limit).
- Options form generated from each widget type's options schema, reusing the generated-form code from T2.8.
- Pages list entry points ("Build" and "New page from blank").

Out of scope (and where it is covered instead):

- Drill-down (T4.5), saved reports (T4.6), CSV and Excel export (T4.7), pie chart and date presets (T4.8), version history with rollback in the builder (T4.9), templates (T4.10).
- AI-generated pages (Spec 06, which renders its drafts in this builder for review).
- Module widget types appear in the palette once Spec 06 (R6.2) filters them per tenant; until then the palette shows the core registry.

## 4. Requirements

### 4.1 Builder

- R4.1 A user with `pages.edit` shall open any page draft in the builder at `/admin/pages/<key>/build`, or create a blank page there; a user without it shall get the standard refusal.
- R4.2 The palette shall list the widget types the tenant may use, with name and description from the registry.
- R4.3 The canvas shall render the page's 12-column grid with each widget at its `x`, `y`, `w`, `h`; dragging a widget shall move it, its handles shall resize it, and both shall snap to grid cells; a widget shall never overflow the 12 columns (R1.31) and overlapping placements shall push later widgets down.
- R4.4 Selecting a widget shall open the inspector with: title, the query builder (R4.6), the options form (R4.7) and remove; keyboard users shall be able to move and resize the selected widget with arrow keys.
- R4.5 The builder shall keep an undo history of at least 50 steps for the open session and warn before leaving with unsaved changes.

### 4.2 Query builder

- R4.6 The query builder shall offer only what the semantic API accepts for the tenant: metrics (multi-select), dimensions including those reached through relations, a time dimension with grain, filters per dimension (equals, in, between, date range), sort by any selected metric or dimension, and a limit. It shall build a `semanticQuerySchema` document and show the API's validation message inline when the query is refused.

### 4.3 Options and filters

- R4.7 The options form shall be generated from the widget type's options schema (as R2.16 does for connector forms); invalid options shall show the schema's message beside the field.
- R4.8 Page settings shall edit title, description, required permission (chosen from registered permissions) and page filters (dimension, type, label, default).

### 4.4 Preview, save and publish

- R4.9 The canvas shall render every widget with live data through the semantic query API, re-querying when its query or the page filters change, with the same components the portal uses.
- R4.10 Saving shall write a new draft version through the existing configuration API; the document shall pass `pageSchema` and each widget type's options schema before it is sent, and the server shall validate again.
- R4.11 A user with `pages.publish` shall publish from the builder; the builder shall offer to add the page to the tenant menu at a chosen position (writing a menu draft and publishing it with the same confirmation).
- R4.12 The JSON view shall show the same document; edits there shall round-trip into the visual canvas when valid.
- R4.13 The builder and its helpers shall contain no SQL and no business nouns (lint and the no-SQL scan apply).

## 5. Design

### 5.1 Files

- `apps/web/app/admin/pages/[key]/build/page.tsx`, `apps/web/app/admin/pages/new/build/page.tsx`.
- `apps/web/components/admin/builder/`: `builder.tsx` (state with undo), `canvas.tsx` (grid with move and resize through pointer events and `@dnd-kit/core`), `palette.tsx`, `inspector.tsx`, `query-builder.tsx`, `page-settings.tsx`.
- `apps/web/lib/admin/builder.ts` (+ tests): pure functions for placement (`place`, `move`, `resize`, `resolveOverlaps`), query building from selections, document assembly and validation.
- `apps/web/lib/admin/json-schema-form.ts`: the generated-form helpers moved out of `lib/admin/sources.ts` (T2.8) so sources and the builder share them; sources keeps its tests.
- `GET /semantic/catalog` (API, `semantic.query`): metrics, dimensions (with relation paths), time dimensions and grains for the tenant, so the builder needs no knowledge of entity types.

### 5.2 Key interfaces

```ts
// apps/web/lib/admin/builder.ts
export interface Placement {
  x: number;
  y: number;
  w: number;
  h: number;
}
export function move(widgets: Widget[], index: number, to: Pick<Placement, 'x' | 'y'>): Widget[];
export function resize(widgets: Widget[], index: number, to: Pick<Placement, 'w' | 'h'>): Widget[];
export function resolveOverlaps(widgets: Widget[]): Widget[]; // pushes later widgets down
export function buildQuery(selection: QuerySelection): SemanticQuery; // validated by semanticQuerySchema
```

No new table: pages remain `config_objects` of kind `page` with versions (Spec 01 R1.30).

## 6. Tasks

### Demo track (in this order; parallel where marked)

- [x] T4.1 `GET /semantic/catalog` and the shared JSON-schema form helpers moved to `lib/admin/json-schema-form.ts`. (R4.6, R4.7) Tests: catalog lists relation dimensions per tenant and nothing of another tenant; existing sources form tests still pass.
- [x] T4.2 Builder state and placement helpers, canvas with move and resize, palette, keyboard moves, undo. (R4.1 to R4.5) Tests: unit tests for `move`, `resize`, `resolveOverlaps`, undo; component test for keyboard move. (parallel with T4.1)
- [x] T4.3 Inspector: query builder, options form, page settings, live preview, save, publish, add to menu, JSON round trip. (R4.6 to R4.12) Tests: unit tests for `buildQuery` and document assembly with the expected JSON; e2e `e2e/page-builder.spec.ts` building the gate page. (after T4.1, T4.2)
- [x] T4.4 Gate run `pnpm gate:04` with evidence in `docs/specs/evidence/04/`; `docs/DEMO.md` builder step. (R4.13) A person ticks the gate.

### After the demo (planned, in order)

- [ ] T4.5 Drill-down: a widget declares a drill path; clicking a value re-queries with that filter and the next dimension; breadcrumb back.
- [ ] T4.6 Saved reports: a page plus its filters saved under a name, shared within the tenant, listed in the menu.
- [ ] T4.7 Exports: CSV and Excel for any table widget, generated by the worker, signed download link, `records.export`, audit row.
- [ ] T4.8 Pie chart widget; date presets (this month, last 30 days, year to date).
- [ ] T4.9 Version history in the builder with rollback to any published version.
- [ ] T4.10 Page templates from existing pages.

## 7. Test plan

The gate scenario in section 2 as `e2e/gate-04.spec.ts` on the seeded `demo` tenant. Unit tests cover every pure helper with table-driven cases; the e2e uses pointer drags and keyboard moves.

## 8. Open questions

- [ ] None blocking. Layout behaviour on narrow screens follows the portal's existing responsive rules.

## 9. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | By    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 2026-12-18 | Created from `docs/ARCHITECTURE.md`, "Configuration-driven UI". Demo track T4.1 to T4.4 holds the page builder the product owner selected for the demo; drill-down, saved reports, exports and the rest follow after the demo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Agent |
| 2026-12-18 | Approved by the product owner, who asked to start development with the proposed defaults.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Agent |
| 2026-12-18 | T4.2 (agent-added): drag and resize use plain pointer events with pointer capture rather than `@dnd-kit/core`; the grid maths lives in pure helpers (`snapDelta`, `move`, `resize`), and a drag previews live and commits once on release, so one drag is one undo step. The placed widget keeps its cell and others are pushed down in document order. Undo keeps 100 steps. Widget types may declare an optional `defaultSize` (KPI 3x2, table 6x5, bar and line 6x4, filter bar 12x2, text 4x2, otherwise 6x4). Selected widgets take arrows to move, shift+arrows to resize, Delete and Escape; widget content is inert on the canvas. Unsaved changes are guarded with `beforeunload` and a confirm on in-app links. The inspector mounts through `InspectorProps` (default `InspectorSlot`). Vitest gained the `@/` alias and the automatic JSX runtime for web component tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Agent |
| 2026-12-18 | T4.1 (agent-added): `GET /semantic/catalog` (`semantic.query`) is built by `buildCatalog` in `@tessera/semantic` from the same model and read check as `POST /semantic/query`, using the planner's one-hop unambiguous relation rule and `checkFilter`'s operators per field type. Each metric and dimension carries `compatible` (dimensions with `via` for relations, time dimensions, `defaultTime`). Unreadable entity types, ambiguous relations and formula metrics spanning entity types are left out. An API test sends every catalog entry as a minimal query; it found that `in` on date, number, boolean and reference fields failed with a 500, so the Postgres dialect now binds `in` arrays as `text[]` and casts (`numeric` for metric filters). Form helpers moved to `lib/admin/json-schema-form.ts` (re-exported from `sources.ts`); `JsonSchemaFields` takes `testIdPrefix` and per-path `errors`; sources passes `source` and keeps its test ids.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Agent |
| 2026-12-18 | T4.3 (agent-added): inspector, query builder, page settings, JSON dialog and menu dialog are separate components in `components/admin/builder/`; pure helpers in `lib/admin/builder-document.ts`. `buildQuery(selection, { timeColumnKey, maxLimit })` returns `{ ok, query }` or issues with paths; `selectionOf` is its reverse and keeps unsupported filters as `preserved`. Only catalog-compatible choices are offered; operators are equals, is one of and between (date range on dates). Text edits commit after 600 ms, on blur or Enter (one undo step); incomplete queries stay in the inspector. Options use the generated form via `jsonSchemaOfZod` added to `@tessera/schemas`. Page settings show when no widget is selected; permissions come from `GET /permissions` when the user holds `roles.manage`, else free text; page filter types follow what the portal renders (no `between` control). Save validates on the client, then `PUT ?version=N`; 409 keeps edits with a conflict message; a new page's address becomes `/admin/pages/<key>/build` after first save. Add to menu needs a saved page, edits the `main` menu draft and publishes it, or saves the draft and says someone must publish without `pages.publish`. The JSON dialog needs only `pageSchema`; applying is one undo step. At merge the builder preview was combined with T6.3's companion queries, run on the filtered query as the portal does. | Agent |
| 2026-12-18 | T4.4 (agent-added): the gate builds `cash_overview_<base36 time>` (title "Cash overview") so it can be rerun; `beforeAll` deletes earlier `cash_overview_*` pages and their `main` menu entries. The stored document is checked with `pageSchema` from `@tessera/schemas` and a keyword scan; each widget's SQL comes from `POST /semantic/query?explain=true` for the stored queries and for every query the Viewer's portal sent. No REST stand-in is started. The JSON round trip edits the KPI title and page description after the visual build. At the gate run the Period filter locator was made exact (the date filter now has a "Period presets" group).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Agent |
