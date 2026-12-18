# @tessera/web

Next.js application serving both the tenant portal (on tenant subdomains) and the admin console (on the platform host), gated by role. Pages render from configuration through the widget registry; there is no tenant-specific code here.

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

## Styling

`app/(portal)/portal.css` sets the `--tessera-*` variables the widget package reads, lays out the shell and the grid, and nothing more. Design tokens move to `@tessera/ui` when that package arrives.
