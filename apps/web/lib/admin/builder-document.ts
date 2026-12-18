/**
 * Pure helpers behind the page builder's inspector, page settings, save, menu and JSON view
 * (Spec 04, R4.6 to R4.12): the query builder's selection and `buildQuery`, which turns it into a
 * `semanticQuerySchema` document; the reverse, so a stored query opens in the builder; document
 * assembly and the checks a draft passes before it is sent (the page schema, each widget type's
 * options schema and query spec); page-filter helpers; menu-entry assembly; and the JSON round
 * trip. Framework-free so each rule is table-tested; the components only call these.
 *
 * Nothing here knows an entity type or a field: dimension and metric keys come from the
 * tenant's semantic catalog, and widget rules from the widget registry.
 */
import {
  MAX_QUERY_LIMIT,
  menuSchema,
  pageSchema,
  semanticQuerySchema,
  type Filter,
  type Menu,
  type MenuItem,
  type Page,
  type SemanticQuery,
  type Widget,
} from '@tessera/schemas';
import { checkQuery, DATE_RANGE_PRESETS, type QuerySpec } from '@tessera/widgets/schemas';
import type { CatalogFieldType, CatalogTimeGrain } from './semantic-catalog';

/** A problem with a path relative to what was checked (dotted, `filters.0.value`). */
export interface DocumentIssue {
  path: string;
  message: string;
}

// ---------------------------------------------------------------------------------------------
// Query selection and buildQuery (R4.6)
// ---------------------------------------------------------------------------------------------

/** The filter operators the query builder offers; each is shown only where the catalog allows it. */
export const BUILDER_FILTER_OPS = ['eq', 'in', 'between'] as const;
export type BuilderFilterOp = (typeof BUILDER_FILTER_OPS)[number];

/** How a filter's typed text becomes a query value. */
export type FilterValueKind = 'text' | 'number' | 'date' | 'boolean';

/** One editable filter row: values are the text the user typed, converted by `kind` on build. */
export interface FilterSelection {
  ref: string;
  op: BuilderFilterOp;
  kind: FilterValueKind;
  /** `eq`: one value; `in`: one or more; `between`: low and high (a date range on dates). */
  values: string[];
}

export interface TimeSelection {
  /** The time dimension; null uses the root entity type's default time field. */
  field: string | null;
  grain: CatalogTimeGrain | null;
  /** Inclusive start date, `YYYY-MM-DD`. */
  from: string;
  /** Exclusive end date, `YYYY-MM-DD` (the semantic query's half-open range). */
  to: string;
}

export interface SortSelection {
  ref: string;
  dir: 'asc' | 'desc';
}

/** Everything the query builder edits for one widget. */
export interface QuerySelection {
  metrics: string[];
  dimensions: string[];
  time: TimeSelection | null;
  filters: FilterSelection[];
  sort: SortSelection[];
  limit: number | null;
  /** Filters the builder cannot edit (operators it does not offer), kept as they were. */
  preserved: Filter[];
}

export const EMPTY_SELECTION: QuerySelection = {
  metrics: [],
  dimensions: [],
  time: null,
  filters: [],
  sort: [],
  limit: null,
  preserved: [],
};

export interface BuildQueryOptions {
  /** Column key of the time bucket (the catalog's `timeColumnKey`), so it can be a sort key. */
  timeColumnKey?: string | undefined;
  /** The largest limit the API takes (the catalog's `limit.max`). */
  maxLimit?: number | undefined;
}

export type BuildQueryResult =
  { ok: true; query: SemanticQuery | null } | { ok: false; issues: DocumentIssue[] };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The value kind a catalog field type's filter values take. */
export function valueKindOf(type: CatalogFieldType): FilterValueKind {
  switch (type) {
    case 'timestamp':
    case 'date':
      return 'date';
    case 'money':
    case 'quantity':
    case 'integer':
    case 'decimal':
      return 'number';
    case 'boolean':
      return 'boolean';
    default:
      return 'text';
  }
}

function convertValue(
  text: string,
  kind: FilterValueKind,
  path: string,
  issues: DocumentIssue[],
): unknown {
  const value = text.trim();
  if (value === '') {
    issues.push({ path, message: 'Enter a value' });
    return undefined;
  }
  switch (kind) {
    case 'number': {
      const n = Number(value);
      if (!Number.isFinite(n)) issues.push({ path, message: 'Enter a number' });
      return n;
    }
    case 'boolean':
      if (value !== 'true' && value !== 'false') issues.push({ path, message: 'Choose yes or no' });
      return value === 'true';
    case 'date':
      if (!ISO_DATE.test(value)) issues.push({ path, message: 'Enter a date (YYYY-MM-DD)' });
      return value;
    case 'text':
      return value;
  }
}

function buildFilter(f: FilterSelection, i: number, issues: DocumentIssue[]): Filter | null {
  const base = `filters.${i}`;
  const before = issues.length;
  if (f.ref === '') issues.push({ path: `${base}.ref`, message: 'Choose a dimension' });
  let value: unknown;
  switch (f.op) {
    case 'eq':
      value = convertValue(f.values[0] ?? '', f.kind, `${base}.value`, issues);
      break;
    case 'in': {
      const texts = f.values.map((v) => v.trim()).filter((v) => v !== '');
      if (texts.length === 0)
        issues.push({ path: `${base}.value`, message: 'Enter one or more values' });
      value = texts.map((t, n) => convertValue(t, f.kind, `${base}.value.${n}`, issues));
      break;
    }
    case 'between': {
      const low = convertValue(f.values[0] ?? '', f.kind, `${base}.value.0`, issues);
      const high = convertValue(f.values[1] ?? '', f.kind, `${base}.value.1`, issues);
      value = [low, high];
      break;
    }
  }
  if (issues.length > before) return null;
  return { ref: f.ref, op: f.op, value };
}

/**
 * The semantic query for a selection, validated by `semanticQuerySchema`: metrics, dimensions,
 * filters (typed by their value kind), a time range with optional field and grain, sort and limit.
 * An empty selection is `query: null` (the widget has no query yet); anything incomplete or
 * invalid is a list of issues with paths the query builder shows beside its controls.
 */
export function buildQuery(
  selection: QuerySelection,
  options: BuildQueryOptions = {},
): BuildQueryResult {
  const empty =
    selection.metrics.length === 0 &&
    selection.dimensions.length === 0 &&
    selection.time === null &&
    selection.filters.length === 0 &&
    selection.sort.length === 0 &&
    selection.limit === null &&
    selection.preserved.length === 0;
  if (empty) return { ok: true, query: null };

  const issues: DocumentIssue[] = [];
  if (selection.metrics.length + selection.dimensions.length === 0)
    issues.push({ path: 'metrics', message: 'Choose at least one metric or dimension' });

  const filters = [
    ...selection.filters
      .map((f, i) => buildFilter(f, i, issues))
      .filter((f): f is Filter => f !== null),
    ...selection.preserved,
  ];

  const query: SemanticQuery = {
    metrics: [...selection.metrics],
    dimensions: [...selection.dimensions],
    filters,
  };

  const { time } = selection;
  if (time) {
    if (!ISO_DATE.test(time.from))
      issues.push({ path: 'time.from', message: 'Enter a start date (YYYY-MM-DD)' });
    if (!ISO_DATE.test(time.to))
      issues.push({ path: 'time.to', message: 'Enter an end date (YYYY-MM-DD)' });
    else if (ISO_DATE.test(time.from) && time.from >= time.to)
      issues.push({ path: 'time.to', message: 'The end date must be after the start date' });
    query.time = {
      ...(time.field !== null ? { field: time.field } : {}),
      from: time.from,
      to: time.to,
      ...(time.grain !== null ? { grain: time.grain } : {}),
    };
  }

  if (selection.sort.length > 0) {
    const sortable = new Set([...selection.metrics, ...selection.dimensions]);
    if (time?.grain && options.timeColumnKey) sortable.add(options.timeColumnKey);
    selection.sort.forEach((s, i) => {
      if (!sortable.has(s.ref))
        issues.push({
          path: `sort.${i}.ref`,
          message: 'Sort by a selected metric or dimension',
        });
    });
    query.orderBy = selection.sort.map((s) => ({ ref: s.ref, dir: s.dir }));
  }

  if (selection.limit !== null) {
    const max = Math.min(options.maxLimit ?? MAX_QUERY_LIMIT, MAX_QUERY_LIMIT);
    if (!Number.isInteger(selection.limit) || selection.limit < 1 || selection.limit > max)
      issues.push({ path: 'limit', message: `Enter a whole number from 1 to ${max}` });
    query.limit = selection.limit;
  }

  if (issues.length > 0) return { ok: false, issues };
  const parsed = semanticQuerySchema.safeParse(query);
  if (!parsed.success)
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.message,
      })),
    };
  return { ok: true, query: parsed.data };
}

function kindOfValue(value: unknown): FilterValueKind {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string' && ISO_DATE.test(value)) return 'date';
  return 'text';
}

function asText(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

/**
 * The selection a stored query opens with: the inverse of {@link buildQuery}, so
 * `buildQuery(selectionOf(q))` gives `q` back. Filters with operators the builder does not offer
 * are kept in `preserved`; a time range given as timestamps keeps its date part.
 */
export function selectionOf(query: SemanticQuery | undefined): QuerySelection {
  if (!query) return EMPTY_SELECTION;
  const filters: FilterSelection[] = [];
  const preserved: Filter[] = [];
  for (const f of query.filters) {
    const op = f.op;
    if (op === 'eq' && !Array.isArray(f.value)) {
      filters.push({ ref: f.ref, op, kind: kindOfValue(f.value), values: [asText(f.value)] });
    } else if (op === 'in' && Array.isArray(f.value)) {
      const values: unknown[] = f.value;
      filters.push({
        ref: f.ref,
        op,
        kind: kindOfValue(values[0]),
        values: values.map(asText),
      });
    } else if (op === 'between' && Array.isArray(f.value) && f.value.length === 2) {
      const values: unknown[] = f.value;
      filters.push({
        ref: f.ref,
        op,
        kind: kindOfValue(values[0]),
        values: values.map(asText),
      });
    } else {
      preserved.push(f);
    }
  }
  return {
    metrics: [...query.metrics],
    dimensions: [...query.dimensions],
    time: query.time
      ? {
          field: query.time.field ?? null,
          grain: query.time.grain ?? null,
          from: query.time.from.slice(0, 10),
          to: query.time.to.slice(0, 10),
        }
      : null,
    filters,
    sort: (query.orderBy ?? []).map((o) => ({ ref: o.ref, dir: o.dir })),
    limit: query.limit ?? null,
    preserved,
  };
}

/**
 * The time range a newly enabled time dimension starts with: the whole of last year and this
 * year, so a chart shows data at once; the user narrows it.
 */
export function defaultTimeRange(now: Date = new Date()): Pick<TimeSelection, 'from' | 'to'> {
  const year = now.getUTCFullYear();
  return { from: `${year - 1}-01-01`, to: `${year + 1}-01-01` };
}

// ---------------------------------------------------------------------------------------------
// Widget and document assembly (R4.7, R4.10)
// ---------------------------------------------------------------------------------------------

/** What the checks need of a widget type: its options schema and query spec. */
export interface WidgetTypeRules {
  optionsSchema: {
    safeParse(value: unknown):
      | { success: true }
      | {
          success: false;
          error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] };
        };
  };
  querySpec: QuerySpec;
}

export type WidgetTypeLookup = (type: string) => WidgetTypeRules | null;

/** The widget with its query replaced, or removed when `query` is null. */
export function withQuery(widget: Widget, query: SemanticQuery | null): Widget {
  const next: Widget = { ...widget };
  delete next.query;
  return query === null ? next : { ...next, query };
}

/** The document with widget `index` replaced. */
export function replaceWidget(page: Page, index: number, widget: Widget): Page {
  if (index < 0 || index >= page.widgets.length) return page;
  return { ...page, widgets: page.widgets.map((w, i) => (i === index ? widget : w)) };
}

/**
 * Options with one top-level value set, or removed when it is empty text or undefined (so an
 * optional field cleared in the form leaves the document rather than failing as `""`).
 */
export function setOption(
  options: Readonly<Record<string, unknown>>,
  name: string,
  value: unknown,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...options };
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) delete next[name];
  else next[name] = value;
  return next;
}

/** Issues of a widget's options against its type's schema, keyed by dotted path (`''` for the root). */
export function optionErrors(rules: WidgetTypeRules, options: unknown): Record<string, string> {
  const parsed = rules.optionsSchema.safeParse(options);
  if (parsed.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const path = issue.path.map(String).join('.');
    errors[path] ??= issue.message;
  }
  return errors;
}

/** Every issue of one widget: an unknown type, its options and its query against the type's spec. */
export function widgetIssues(widget: Widget, lookup: WidgetTypeLookup): DocumentIssue[] {
  const rules = lookup(widget.type);
  if (!rules) return [{ path: 'type', message: `unknown widget type "${widget.type}"` }];
  const issues: DocumentIssue[] = Object.entries(optionErrors(rules, widget.options)).map(
    ([path, message]) => ({ path: path === '' ? 'options' : `options.${path}`, message }),
  );
  return [...issues, ...checkQuery(rules.querySpec, widget.query)];
}

export type DocumentCheck = { ok: true; page: Page } | { ok: false; issues: DocumentIssue[] };

/**
 * The checks a draft passes before it is saved (R4.10) or taken from the JSON view (R4.12):
 * `pageSchema`, then each widget's options schema and query spec, with paths from the document
 * root (`widgets.2.options.title`). The server validates again.
 */
export function checkDocument(document: unknown, lookup: WidgetTypeLookup): DocumentCheck {
  const parsed = pageSchema.safeParse(document);
  if (!parsed.success)
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.message,
      })),
    };
  const issues = parsed.data.widgets.flatMap((widget, i) =>
    widgetIssues(widget, lookup).map((issue) => ({
      path: `widgets.${i}.${issue.path}`,
      message: issue.message,
    })),
  );
  return issues.length > 0 ? { ok: false, issues } : { ok: true, page: parsed.data };
}

/** What page settings edit (R4.8); empty text removes the optional field. */
export interface PageSettingsPatch {
  key?: string;
  title?: string;
  description?: string;
  permission?: string;
}

/** The document with page settings applied; an emptied title or description leaves the document. */
export function applyPageSettings(page: Page, patch: PageSettingsPatch): Page {
  const next: Page = { ...page };
  if (patch.key !== undefined) next.key = patch.key.trim();
  if (patch.permission !== undefined) next.permission = patch.permission.trim();
  for (const name of ['title', 'description'] as const) {
    const value = patch[name];
    if (value === undefined) continue;
    const trimmed = value.trim();
    if (trimmed === '') delete next[name];
    else next[name] = trimmed;
  }
  return next;
}

// ---------------------------------------------------------------------------------------------
// Page filters (R4.8)
// ---------------------------------------------------------------------------------------------

export type PageFilter = Page['filters'][number];
export type PageFilterType = PageFilter['type'];

/**
 * The page filter types a dimension can take, as far as the portal renders them: a date range for
 * a time dimension; a multiple or single select otherwise. `between` has no portal control yet.
 */
export function pageFilterTypesFor(dimension: { time: boolean }): PageFilterType[] {
  return dimension.time ? ['date_range'] : ['in', 'eq'];
}

/** The `default` a page filter stores for the text in the settings form; undefined for none. */
export function pageFilterDefault(type: PageFilterType, text: string): unknown {
  const value = text.trim();
  if (value === '') return undefined;
  switch (type) {
    case 'in':
      return value
        .split(',')
        .map((v) => v.trim())
        .filter((v) => v !== '');
    case 'eq':
      return value;
    case 'date_range':
      return (DATE_RANGE_PRESETS as readonly string[]).includes(value) ? value : undefined;
    case 'between':
      return undefined;
  }
}

/** The settings form's text for a stored page filter default. */
export function pageFilterDefaultText(filter: PageFilter): string {
  const d = filter.default;
  if (Array.isArray(d)) return d.map(asText).join(', ');
  return typeof d === 'string' ? d : '';
}

/** A page filter with its default set from form text (removed when empty or not applicable). */
export function withPageFilterDefault(filter: PageFilter, text: string): PageFilter {
  const next: PageFilter = { ...filter };
  delete next.default;
  const value = pageFilterDefault(filter.type, text);
  return value === undefined ? next : { ...next, default: value };
}

// ---------------------------------------------------------------------------------------------
// Menu entry (R4.11)
// ---------------------------------------------------------------------------------------------

/** Where a new menu entry goes among the top-level items. */
export type MenuPosition = { at: 'start' } | { at: 'end' } | { at: 'after'; index: number };

/** Whether any item, at any depth, opens `pageKey`. */
export function menuHasPage(items: readonly MenuItem[], pageKey: string): boolean {
  return items.some(
    (item) =>
      item.pageKey === pageKey || (item.children ? menuHasPage(item.children, pageKey) : false),
  );
}

export type MenuEntryResult =
  { ok: true; changed: boolean; menu: Menu } | { ok: false; issues: DocumentIssue[] };

/**
 * The menu with an entry for the page at `position`, validated by `menuSchema`. A menu that does
 * not exist yet starts empty under `menuKey`; a menu that already opens the page is unchanged.
 */
export function addMenuEntry(
  menu: Menu | null,
  menuKey: string,
  entry: { label: string; pageKey: string },
  position: MenuPosition,
): MenuEntryResult {
  const base: Menu = menu ?? { kind: 'menu', key: menuKey, items: [] };
  if (menuHasPage(base.items, entry.pageKey)) return { ok: true, changed: false, menu: base };
  const item: MenuItem = { label: entry.label.trim(), pageKey: entry.pageKey };
  const items = [...base.items];
  const at =
    position.at === 'start'
      ? 0
      : position.at === 'end'
        ? items.length
        : Math.min(Math.max(position.index + 1, 0), items.length);
  items.splice(at, 0, item);
  const parsed = menuSchema.safeParse({ ...base, items });
  if (!parsed.success)
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.message,
      })),
    };
  return { ok: true, changed: true, menu: parsed.data };
}

// ---------------------------------------------------------------------------------------------
// JSON round trip (R4.12)
// ---------------------------------------------------------------------------------------------

/**
 * The document typed into the JSON view (R4.12). It must pass `pageSchema` to replace the canvas;
 * widget-level problems (options, queries) do not block it, because the canvas holds unfinished
 * widgets too, and they are listed in `widgetIssues` for the save check to insist on later. When
 * the page has been saved its key is fixed (the key is the address of the stored object).
 */
export function parseDocumentJson(
  text: string,
  lookup: WidgetTypeLookup,
  options: { lockedKey?: string | null | undefined } = {},
):
  { ok: true; page: Page; widgetIssues: DocumentIssue[] } | { ok: false; issues: DocumentIssue[] } {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (e) {
    return {
      ok: false,
      issues: [
        { path: '', message: `Not valid JSON: ${e instanceof Error ? e.message : String(e)}` },
      ],
    };
  }
  const parsed = pageSchema.safeParse(value);
  if (!parsed.success)
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.message,
      })),
    };
  if (options.lockedKey && parsed.data.key !== options.lockedKey)
    return {
      ok: false,
      issues: [
        {
          path: 'key',
          message: `The key of a saved page cannot change; expected ${options.lockedKey}`,
        },
      ],
    };
  const checked = checkDocument(parsed.data, lookup);
  return { ok: true, page: parsed.data, widgetIssues: checked.ok ? [] : checked.issues };
}

/** The JSON view's text for a document. */
export function documentJson(page: Page): string {
  return JSON.stringify(page, null, 2);
}
