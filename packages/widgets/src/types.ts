import type { ComponentType } from 'react';
import type { z } from 'zod';
import type { SemanticQuery } from '@tessera/schemas';
import type { ColumnMeta, QueryWarning } from '@tessera/semantic';
import type { QuerySpec } from './schemas/query-spec';

export type { ColumnMeta, QueryWarning };

/** What the semantic query API returns: typed columns plus rows keyed by column key. */
export interface WidgetData {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  /** Caveats of a correct result, such as amounts left out for want of a rate (R2.23). */
  warnings?: QueryWarning[] | undefined;
}

/** The state of one query the renderer runs for a widget. */
export interface WidgetResult {
  data: WidgetData | null;
  loading: boolean;
  error: string | null;
}

/**
 * A page-level filter value as the filter bar emits it. The page renderer turns these into
 * semantic query filters (`in` on the dimension, `between` on the time field) for every widget.
 */
export type FilterValue =
  | { dimension: string; type: 'in'; value: string[] }
  | { dimension: string; type: 'date_range'; value: { from: string; to: string } };

/**
 * The one props shape every widget component receives. Widgets never fetch and never hold SQL:
 * the page renderer runs the widget's query and passes the result in.
 */
export interface WidgetProps<TOptions = unknown> {
  options: TOptions;
  data: WidgetData | null;
  loading: boolean;
  error: string | null;
  /** The query the data came from, so a widget can read the time grain and the filters. */
  query?: SemanticQuery | undefined;
  /**
   * The page's current filter values, so a filter widget can show a state it did not create
   * (one restored from the URL, or set by another control on the page).
   */
  filters?: readonly FilterValue[] | undefined;
  /** Filter widgets call this; the renderer re-queries every widget on the page (R1.34). */
  onFilterChange?: ((filters: FilterValue[]) => void) | undefined;
  /**
   * Results of the type's `companionQueries`, by name, for a widget that compares its query with
   * related ones (a previous period, for example). Absent when the type declares none.
   */
  companions?: Readonly<Record<string, WidgetResult>> | undefined;
}

export type WidgetComponent<TOptions = unknown> = ComponentType<WidgetProps<TOptions>>;

/** A storybook-style example a gallery can render and a smoke test can mount. */
export interface WidgetExample<TOptions = unknown> {
  name: string;
  options: TOptions;
  data: WidgetData | null;
  query?: SemanticQuery;
  loading?: boolean;
  error?: string;
  /** Results of the type's companion queries, for types that declare them. */
  companions?: Readonly<Record<string, WidgetResult>>;
}

export interface WidgetTypeDefinition<TOptions = unknown> {
  /** Lower snake case; the `type` a widget instance names. */
  key: string;
  name: string;
  description?: string;
  component: WidgetComponent<TOptions>;
  optionsSchema: z.ZodType<TOptions>;
  querySpec: QuerySpec;
  examples: readonly WidgetExample<TOptions>[];
  /**
   * Filter widgets only: the dimensions an instance with these options controls. The page
   * renderer replaces exactly those entries of the page filter state when the widget emits.
   */
  filterDimensions?: ((options: TOptions) => string[]) | undefined;
  /**
   * Grid cells a new instance takes when a builder adds it to a page (columns of 12, rows). A
   * builder falls back to its own default when a type leaves this out.
   */
  defaultSize?: { w: number; h: number } | undefined;
  /**
   * Further semantic queries the widget needs besides its own, by name, derived from its query
   * after the page filters are merged in (for example the same metric over a previous period).
   * The renderer runs each through the semantic query API and passes the results to the component
   * as `companions`. Pure: the widget still never fetches and never holds SQL.
   */
  companionQueries?:
    | ((query: SemanticQuery, options: TOptions) => Readonly<Record<string, SemanticQuery>>)
    | undefined;
}
