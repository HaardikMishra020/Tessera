# @tessera/widgets

The widget registry, the six core widget types (KPI card, table, bar chart, line chart, filter bar, text block) and the one value formatter (Spec 01, R1.33). A widget receives a semantic query result and its validated options and nothing else: it never fetches and never holds SQL. Data fetching is the page renderer's job in `apps/web`.

## Two entry points

| Import                     | Contents                                                                                                                      | React |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----- |
| `@tessera/widgets`         | Registry, components, `CORE_WIDGET_TYPES`, `formatValue`, `WidgetGallery`, everything from the schemas entry                  | Yes   |
| `@tessera/widgets/schemas` | `WIDGET_OPTION_SCHEMAS`, `validateWidgetOptions`, `WIDGET_QUERY_SPECS`, `checkQuery`, the per-widget option schemas and types | No    |

The API validates pages through the schemas entry. Nothing under `src/schemas/` may import React or a component; a dependency-cruiser rule (`widget-schemas-stay-react-free`) enforces it.

## Contract

```ts
interface WidgetProps<TOptions> {
  options: TOptions; // already parsed by the type's optionsSchema
  data: { columns: ColumnMeta[]; rows: Record<string, unknown>[] } | null;
  loading: boolean;
  error: string | null;
  query?: SemanticQuery; // for the time grain and filters
  filters?: readonly FilterValue[]; // the page's current filter values (filter widgets show them)
  onFilterChange?: (filters: FilterValue[]) => void; // filter widgets only
  companions?: Record<string, { data; loading; error }>; // results of the type's companionQueries
}
```

A widget type that compares its query with related ones (a previous period, for example) declares `companionQueries(query, options)`: named semantic queries derived from its query after the page filters are merged in. The renderer runs each through the semantic query API and passes the results as `companions: Record<name, { data, loading, error }>`. The widget still never fetches.

A filter widget type also declares `filterDimensions(options)`: the dimensions an instance controls. The page renderer replaces exactly those entries of the page filter state when the widget emits, so several filter sources on one page never overwrite each other.

`ColumnMeta` comes from the semantic query API (`@tessera/semantic`): key, kind (`dimension`, `metric`, `time`), type, format, currency, unit. Numeric aggregates arrive as numeric strings. Every cell goes through `formatValue(value, column, { grain, locale })`; nothing else formats a value. Percent metrics are fractions (`0.25` renders as `25.0%`); dates render in UTC.

## Adding a widget type

1. Options schema in `src/schemas/options.ts` (Zod, defaults applied there) and its entry in `WIDGET_OPTION_SCHEMAS`. Keys are lower snake case.
2. Query spec in `src/schemas/query-spec.ts` (`WIDGET_QUERY_SPECS`): how many metrics and dimensions the widget uses and whether it needs a time grain. Page validation runs `checkQuery` with it.
3. Component in `src/widgets/<key>/component.tsx` taking `WidgetProps<YourOptions>`, wrapped in `WidgetFrame` for the title, loading, error and empty states.
4. Examples in `src/widgets/<key>/examples.ts`: `{ name, options, data, query?, loading?, error? }` entries. Use generic words only (activity, party, item, category, region); the no-domain-nouns lint rule rejects business concepts and the examples are what the gallery and the smoke tests render.
5. Definition in `src/core-widgets.ts` and the export from `src/index.ts`.
6. Tests: options accept and reject fixtures in `test/schemas.test.ts`; the render smoke test picks the new examples up automatically.

A module adds a widget type the same way but keeps all of it in the module and registers it through its manifest (`modules/platform-bi` is the reference).

## Registry

`registerWidgetType(definition)`, `getWidgetType(key)` (throws `WidgetRegistryError` with code `unknown_widget_type`), `listWidgetTypes()` work on the default registry the module manifests fill at startup. `createWidgetRegistry()` returns an isolated one for tests and for hosts that assemble their own.
