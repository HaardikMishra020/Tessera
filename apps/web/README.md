# @tessera/web

Next.js application serving both the tenant portal (on tenant subdomains) and the admin console (on the platform host and, for tenant users with the right permissions, under `/admin` on their tenant host), gated by role. Pages render from configuration through the widget registry; there is no tenant-specific code here.

## Admin console (T1.15, R1.36, R1.37)

The console lives under `app/admin/**` with its components in `components/admin/**` and server-side helpers in `lib/admin/*.ts`. Reads happen in server components through `apiFetch` (which forwards the request host and session cookie to the API); writes happen in small client components that call `/api/v1/...` from the browser, which `proxy.ts` forwards to the API with the browser's own cookie. Every form shows the API's error message and, for validation failures, each Zod issue next to its path.

Screens are "generated JSON forms" (R1.37): a textarea holding the document plus an outline of the JSON Schema generated from the Zod schema (`jsonSchemaOf` in `@tessera/schemas`), so the form cannot drift from what the API accepts. Polished builders are Spec 04.

### How to reach it

| Host                              | Who                                                                                             | Entry                                                                                                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin.localhost:3000` (platform) | Platform administrator (seeded `SEED_PLATFORM_ADMIN_EMAIL`)                                     | `/` shows the sign-in form, then the tenant list, the create-tenant form and the "act on a tenant" selector. Every section below then works on the acting tenant. `/` and `/admin` are the same page here. |
| `<slug>.localhost:3000` (tenant)  | A tenant user whose roles carry the section's permission (the seeded Tenant Admin has them all) | Sign in on the portal at `/sign-in`, then open `/admin`. Sections the user may not open show the permission they need.                                                                                     |

### Sections

| URL                                            | Section         | Permission                                | What it does                                                                                                                                                                                                               |
| ---------------------------------------------- | --------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin`                                       | Tenants / home  | platform administrator                    | Tenant list, create tenant (`POST /platform/tenants`), act-as selector. On a tenant host: links to the sections.                                                                                                           |
| `/admin/entity-types`, `/new`, `/:key`         | Entity types    | `entity_types.manage`                     | List; create from an archetype or from JSON; edit the JSON with an optimistic `?version=`; archive.                                                                                                                        |
| `/admin/uploads`, `/admin/uploads/:key`        | Uploads         | `records.upload`, `sources.manage`        | Pick an entity type; upload a CSV or XLSX (multipart); runs with status and a Replay button; the mapping editor (below) with Preview (first 50 rows, mapped data and per-field errors) and Save.                           |
| `/admin/sources`, `/new`, `/:id`               | Sources         | `sources.manage`                          | Live data sources (Spec 02): list with schedule, last run and health; create wizard with the connector's generated form and a test connection; per source the configuration, schedule, runs, mapping and deletion (below). |
| `/admin/semantic`, `/:kind/new`, `/:kind/:key` | Semantic        | `semantic.manage`                         | Dimensions and metrics with create, edit and delete; the built model's fields so dimension keys (`entity_type.field`) are visible.                                                                                         |
| `/admin/pages`, `/new`, `/:key`                | Pages           | `pages.edit` (`pages.publish` to publish) | Draft and published versions, draft JSON editor, Publish, history with Rollback, preview link to the portal (`/<pageKey>?preview=1` on the tenant host).                                                                   |
| `/admin/menus`, `/new`, `/:key`                | Menus           | `pages.edit` (`pages.publish` to publish) | Same as pages for menus.                                                                                                                                                                                                   |
| `/admin/users`                                 | Users and roles | `users.manage` (read: or `roles.manage`)  | Users with roles, create a user with a password and roles, change a user's roles; roles with their permissions.                                                                                                            |
| `/admin/audit`                                 | Audit log       | `audit.view`                              | Newest first, 50 per page, with the before/after payload on demand.                                                                                                                                                        |

### Mapping editor (T2.9, R2.17)

`components/admin/mapping-editor/` is the reusable editor: a column table with one row per target field of the entity type (and an "Add column" for a target the type does not have yet), each with a source column select (the latest run's sample columns, plus "None" and a "Use …" suggestion when a column matches the field's key or name), the target's type and required flag, its transforms (trim, upper and lower as toggles; parse_date, parse_number, map_value, default, concat and split as compact forms with add and remove) and the mapped value of the first previewed row, with the rows that failed on that field counted. A locale box carries decimal, date format, time zone, currency and the rows to skip. The "JSON" toggle shows the textarea (`mapping-text`) bound to the same document; the e2e specs open it before filling the document. Preview and Save are callbacks; the preview table (`preview-row`) highlights the cells with errors.

The component fetches nothing. `MappingEditor` takes `{ entityTypeFields, sampleColumns, sampleRows, value, onChange, onPreview, onSave, preview, status, children }`; `components/admin/upload-mapping-editor.tsx` wraps it for the entity type's upload source (`GET/PUT /entity-types/:key/parser`, `POST .../parser/preview`), and the sources screens wrap it around their own routes. The conversions between the document and the table rows are pure functions in `lib/admin/mapping-table.ts` (`documentToRows`, `rowsToDocument`, `coerceDocument`, `suggestSource`, `starterDocument`) with unit tests; a target the type does not have, or a transform whose parameters the table cannot read, is kept as it is, listed above the table and saved unchanged so the API reports it with its path.

### Sources (T2.8, R2.16)

`app/admin/sources/**` with its components in `components/admin/sources/` and pure helpers in `lib/admin/sources.ts`:

- `/admin/sources` lists the tenant's sources (`sources-table`, `source-row-<id>`) with connector, stream, schedule summary (`scheduleSummary`: "Manual", "Every 15 min", "Cron 0 \* \* \* \* (Europe/London)", "Paused"), last run, health badge and status, a Run now per row (a 409 reads "A run is already in progress") and `source-new`. Upload sources are listed read-only with a link to Uploads.
- `/admin/sources/new` is a three-step wizard on one page: connector cards from `GET /connectors` (`connector-card-<key>`); name and the configuration form (`source-config-form`) generated from the connector's `configJsonSchema` by `jsonSchemaForm`, with Test connection (`source-test`, `source-test-result`); schedule (`source-schedule-kind`, `source-schedule-every` with presets 5, 15, 60 and 1440 minutes or a custom value, cron with a time zone defaulting to the browser's, paused); Save (`source-save`) posts `/sources` and opens the source.
- `/admin/sources/:id` has sections Overview (the same form in edit mode; masked secrets are sent back as the mask unless changed; Test uses the stored secrets while the form is unchanged; Save puts `/sources/:id`), Schedule (`PUT /sources/:id/schedule`), Runs (`source-runs-table`, `run-row-<id>`, Refresh, `source-run-now`, Replay per fetched run, polled every three seconds while a run is in progress), Mapping (the reusable `MappingEditor` over `/sources/:id/parser*` with a target entity type select, `source-mapping-entity-type`, since a live source has no fixed type; sample columns come from the raw records the preview returns for the latest run) and Danger zone (`source-delete`).

`jsonSchemaForm(schema, secretFields)` turns the JSON Schema into a field tree: strings (enums as selects), numbers, booleans, nested objects as fieldsets, discriminated unions (`oneOf` branches sharing a constant property such as `kind`) as a kind select revealing the variant's fields, records of scalars as key/value editors, arrays of scalars as lists, secret paths as password inputs, and anything else as a JSON text field. Every input carries `source-field-<dotted.path>` (`source-field-pagination.kind`, `source-field-auth.token`). A JSON toggle (`source-config-view-json`, `source-config-json`) edits the same document. `defaultsOf` builds the starting document from the schema's defaults. Unit tests: `lib/admin/sources.test.ts`; end to end: `e2e/sources.spec.ts` against the demo REST stand-in and the local Postgres.

`proxy.ts` rewrites every path on the platform host to `/admin/...`, forwards `/api/v1/*` to the API with `X-Forwarded-Host`, and no longer blocks `/admin` on tenant hosts. The e2e walkthrough in `e2e/admin.spec.ts` drives every section and is what the Spec 01 gate reuses.

## Portal routes (tenant hosts, `app/(portal)`)

| Route              | Renders                                                                                                                                                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                | The signed-in home: tenant name, the menu, who is signed in.                                                                                                                                                                                                                                 |
| `/sign-in?next=`   | Email and password sign-in; `next` (a path on this origin) is where the visitor returns to.                                                                                                                                                                                                  |
| `/<pageKey>`       | The published page with that key (R1.32). `?preview=1` loads the draft instead and shows a "Draft preview" banner; the API answers 403 to callers without `pages.preview`. A 404 from the API is the route's 404; a 403 (page permission, R1.35) renders the API's message and nothing else. |
| `/widgets-gallery` | Development only (`NODE_ENV !== 'production'`): every widget type's examples with sample data (R1.33).                                                                                                                                                                                       |

A signed-out visitor to any of these is redirected to `/sign-in?next=<path and query>`.

The menu is `GET /config/menus/main?visible=true`, which the API has already filtered to the items the caller may see; when no `main` menu is published the header lists the published pages the caller may open instead (`GET /config/pages`).

## Page rendering (`components/portal`)

`PageRenderer` is a client component. It registers the core widget types from `@tessera/widgets` once (`widget-registry.ts`), lays widgets on a 12-column CSS grid from their `x`, `y`, `w`, `h` (`lib/portal/grid.ts`, row height `--tessera-row`), parses each widget's options with its type's schema and runs each widget's semantic query through `POST /api/v1/semantic/query` on the page's own origin (`lib/portal/query-client.ts`). Widgets receive `{ options, data, loading, error, query, filters, onFilterChange }` and never fetch. An unknown type or options that do not fit render an inline error card, not a crash. `apps/` may not import `modules/`, so the types come from the package the core module itself registers; module manifests are loaded by the host in Spec 06.

### Page filters (R1.34)

The page-level `filters` of the document render as a filter bar above the grid (`in` as a multiple select, `eq` as a single select, `date_range` as a date range with presets; `between` has no control yet). They and any `filter_bar` widget feed one filter state. A change from any source replaces the entries for the dimensions that source controls (`WidgetTypeDefinition.filterDimensions`) and re-issues every widget's query with the state merged in, with no navigation and no reload (`lib/portal/filters.ts`):

- `in` becomes a query filter `{ ref: dimension, op: 'in', value }`; an empty selection sends no filter.
- `date_range` becomes `time: { field: dimension, from, to }`, keeping the widget's own grain, or replaces only `from` and `to` when the widget's query already has a time range. The inclusive `to` date moves to the following day because the query's range is half-open.
- Filters on dimensions a widget's query cannot reach are still sent; the API decides, and a refused query shows the API's message in that widget.
- A filter source's own query (choices for its controls) runs without the page filters, so a selection never narrows its own choices.

The state is mirrored into the URL with `history.replaceState` so a filtered page can be shared:

```
/<pageKey>?f.<dimension>=a,b&d.<dimension>=<from>..<to>
```

`f.` carries an `in` filter (values comma-separated, each URL-encoded), `d.` a date range (ISO dates). When the URL carries no filter parameters the page filters' `default` values apply (`in`: an array; `eq`: a string; `date_range`: a preset name or `{ from, to }`).

## Shell and styling

`app/tokens.css`, imported by the root layout, sets the `--tessera-*` variables (a light neutral palette with one accent, radii, the grid row height) that the widget package reads inline and that both the portal and the admin console use; a tenant theme later overrides that one block. `components/portal/portal-shell.tsx` is the portal frame: tenant name, the menu as a horizontal nav, who is signed in, sign out; `app/(portal)/portal.css` lays out the shell, the page head (title and `description` from the page document), the filter bar, the grid and the widget frames, and wraps the menu under the tenant name below 1180px. The admin console's `components/admin/admin.module.css` uses the same tokens. Design tokens move to `@tessera/ui` when that package arrives.
