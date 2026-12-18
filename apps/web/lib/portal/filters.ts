/**
 * Page filters (R1.34) as pure functions: how the page's filter values merge into each widget's
 * semantic query, how a filter source replaces the entries it controls, how page-level filter
 * definitions become filter bar controls, and how the whole state travels in the URL so a
 * filtered page can be shared. No React and no fetching here; the renderer calls these.
 */
import type { Page, SemanticQuery } from '@tessera/schemas';
import {
  DATE_RANGE_PRESETS,
  filterBarOptionsSchema,
  presetRange,
  type DateRangePreset,
  type FilterBarOptions,
  type FilterValue,
} from '@tessera/widgets';

export type PageFilter = Page['filters'][number];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** URL parameter prefixes: `f.<dimension>=a,b` for `in`, `d.<dimension>=from..to` for a date range. */
const IN_PREFIX = 'f.';
const DATE_PREFIX = 'd.';
const DATE_SEPARATOR = '..';

/**
 * The filter bar's date range is inclusive dates; the semantic query's time range is half-open
 * (`from <= t < to`). A plain date `to` therefore moves to the following day so the whole last
 * day is included; a timestamp is passed through unchanged.
 */
export function exclusiveEnd(to: string): string {
  if (!ISO_DATE.test(to)) return to;
  const d = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return to;
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Merges the page's filter values into one widget query. An `in` filter becomes a query filter on
 * its dimension (an empty selection is no filter); a `date_range` filter becomes the query's time
 * range on its dimension, keeping the widget's own grain, or replaces only `from` and `to` when
 * the widget already has a time range. Filters on dimensions the widget's query cannot reach are
 * still sent: the API decides, and a refused query shows the API's message in the widget.
 */
export function mergeFilters(query: SemanticQuery, filters: readonly FilterValue[]): SemanticQuery {
  let merged: SemanticQuery = { ...query, filters: [...query.filters] };
  for (const filter of filters) {
    if (filter.type === 'in') {
      if (filter.value.length === 0) continue;
      merged = {
        ...merged,
        filters: [...merged.filters, { ref: filter.dimension, op: 'in', value: [...filter.value] }],
      };
    } else {
      const from = filter.value.from;
      const to = exclusiveEnd(filter.value.to);
      merged = {
        ...merged,
        time: merged.time ? { ...merged.time, from, to } : { field: filter.dimension, from, to },
      };
    }
  }
  return merged;
}

/**
 * Applies what one filter source (the page-level bar or a filter widget) emitted: its own
 * dimensions are replaced wholesale, every other dimension keeps its value. Emitting nothing for
 * a controlled dimension clears it.
 */
export function applyFilterChange(
  current: readonly FilterValue[],
  controlled: readonly string[],
  emitted: readonly FilterValue[],
): FilterValue[] {
  const owned = new Set(controlled);
  for (const value of emitted) owned.add(value.dimension);
  return [...current.filter((f) => !owned.has(f.dimension)), ...emitted];
}

/** A stable text for a filter state, so equal states compare equal whatever their order. */
export function filterStateKey(filters: readonly FilterValue[]): string {
  return JSON.stringify(
    [...filters]
      .map((f) =>
        f.type === 'in'
          ? { dimension: f.dimension, type: f.type, value: [...f.value].sort() }
          : { dimension: f.dimension, type: f.type, value: f.value },
      )
      .sort((a, b) => a.dimension.localeCompare(b.dimension)),
  );
}

function isPreset(value: unknown): value is DateRangePreset {
  return typeof value === 'string' && (DATE_RANGE_PRESETS as readonly string[]).includes(value);
}

function isDateRange(value: unknown): value is { from: string; to: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { from?: unknown }).from === 'string' &&
    typeof (value as { to?: unknown }).to === 'string'
  );
}

/** The filter values a page starts with when the URL carries none: the `default` of each page filter. */
export function defaultFilterValues(
  filters: readonly PageFilter[],
  now = new Date(),
): FilterValue[] {
  const values: FilterValue[] = [];
  for (const filter of filters) {
    const d = filter.default;
    if (d === undefined || d === null) continue;
    switch (filter.type) {
      case 'in':
        if (Array.isArray(d) && d.every((v): v is string => typeof v === 'string') && d.length > 0)
          values.push({ dimension: filter.dimension, type: 'in', value: d });
        break;
      case 'eq':
        if (typeof d === 'string' && d !== '')
          values.push({ dimension: filter.dimension, type: 'in', value: [d] });
        break;
      case 'date_range':
        if (isPreset(d))
          values.push({
            dimension: filter.dimension,
            type: 'date_range',
            value: presetRange(d, now),
          });
        else if (isDateRange(d))
          values.push({ dimension: filter.dimension, type: 'date_range', value: d });
        break;
      case 'between':
        // No page-level control in this increment; a widget's own query may still hold one.
        break;
    }
  }
  return values;
}

/**
 * Page-level filters rendered as filter bar controls: `in` is a multiple select, `eq` a single
 * select, `date_range` a date range with the standard presets. `between` has no control yet.
 * Null when the page defines no renderable filter.
 */
export function pageFilterControls(filters: readonly PageFilter[]): FilterBarOptions | null {
  const controls = filters.flatMap((filter) => {
    switch (filter.type) {
      case 'in':
        return [
          { type: 'select', dimension: filter.dimension, label: filter.label, multiple: true },
        ];
      case 'eq':
        return [
          { type: 'select', dimension: filter.dimension, label: filter.label, multiple: false },
        ];
      case 'date_range':
        return [{ type: 'date_range', dimension: filter.dimension, label: filter.label }];
      case 'between':
        return [];
    }
  });
  if (controls.length === 0) return null;
  return filterBarOptionsSchema.parse({ filters: controls });
}

/** Dimensions whose select control has no static choices, so the renderer must query them. */
export function choiceDimensions(options: FilterBarOptions): string[] {
  return options.filters
    .filter((c) => c.type === 'select' && c.values === undefined)
    .map((c) => c.dimension);
}

/** `f.<dimension>=a,b` and `d.<dimension>=from..to`, replacing any earlier filter parameters. */
export function filtersToSearchParams(
  filters: readonly FilterValue[],
  base: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const params = new URLSearchParams(base);
  for (const key of [...params.keys()]) {
    if (key.startsWith(IN_PREFIX) || key.startsWith(DATE_PREFIX)) params.delete(key);
  }
  for (const filter of filters) {
    if (filter.type === 'in') {
      if (filter.value.length === 0) continue;
      params.set(
        `${IN_PREFIX}${filter.dimension}`,
        filter.value.map((v) => encodeURIComponent(v)).join(','),
      );
    } else {
      params.set(
        `${DATE_PREFIX}${filter.dimension}`,
        `${filter.value.from}${DATE_SEPARATOR}${filter.value.to}`,
      );
    }
  }
  return params;
}

function decodeValue(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The inverse of {@link filtersToSearchParams}; malformed parameters are ignored, not thrown. */
export function filtersFromSearchParams(params: URLSearchParams): FilterValue[] {
  const filters: FilterValue[] = [];
  for (const [key, raw] of params.entries()) {
    if (key.startsWith(IN_PREFIX)) {
      const dimension = key.slice(IN_PREFIX.length);
      const value = raw
        .split(',')
        .map(decodeValue)
        .filter((v) => v !== '');
      if (dimension !== '' && value.length > 0) filters.push({ dimension, type: 'in', value });
    } else if (key.startsWith(DATE_PREFIX)) {
      const dimension = key.slice(DATE_PREFIX.length);
      const at = raw.indexOf(DATE_SEPARATOR);
      if (dimension === '' || at <= 0) continue;
      const from = raw.slice(0, at);
      const to = raw.slice(at + DATE_SEPARATOR.length);
      if (from !== '' && to !== '')
        filters.push({ dimension, type: 'date_range', value: { from, to } });
    }
  }
  return filters;
}

/** Whether the URL carries any filter state at all (then page defaults do not apply). */
export function hasFilterParams(params: URLSearchParams): boolean {
  return [...params.keys()].some((k) => k.startsWith(IN_PREFIX) || k.startsWith(DATE_PREFIX));
}
