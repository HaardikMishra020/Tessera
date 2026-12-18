/**
 * What a widget type needs from its semantic query. Page validation runs {@link checkQuery} for
 * every widget so a KPI card grouped by three dimensions is refused before it is published.
 */
import type { SemanticQueryInput } from '@tessera/schemas';
import type { CoreWidgetKey } from './options';

/** How many of a thing the widget can use: exactly none, exactly one, at least one, or any number. */
export type Cardinality = 'none' | 'one' | 'one_or_more' | 'any';

export interface QuerySpec {
  /** Whether the widget takes a query at all. `none` means the widget shows options only. */
  query: 'required' | 'optional' | 'none';
  metrics: Cardinality;
  dimensions: Cardinality;
  /** `required` means a time range with a grain, so the result carries a time column. */
  time: 'required' | 'optional' | 'none';
}

export interface QueryIssue {
  path: string;
  message: string;
}

const CARDINALITY_TEXT: Record<Cardinality, string> = {
  none: 'none',
  one: 'exactly one',
  one_or_more: 'at least one',
  any: 'any number',
};

function fits(cardinality: Cardinality, count: number): boolean {
  switch (cardinality) {
    case 'none':
      return count === 0;
    case 'one':
      return count === 1;
    case 'one_or_more':
      return count >= 1;
    case 'any':
      return true;
  }
}

/** Issues a widget's query raises against its type's spec; empty when it fits. */
export function checkQuery(spec: QuerySpec, query: SemanticQueryInput | undefined): QueryIssue[] {
  if (query === undefined) {
    return spec.query === 'required'
      ? [{ path: 'query', message: 'this widget needs a query' }]
      : [];
  }
  if (spec.query === 'none') {
    return [{ path: 'query', message: 'this widget does not take a query' }];
  }
  const issues: QueryIssue[] = [];
  const metrics = query.metrics?.length ?? 0;
  const dimensions = query.dimensions?.length ?? 0;
  if (!fits(spec.metrics, metrics)) {
    issues.push({
      path: 'query.metrics',
      message: `expected ${CARDINALITY_TEXT[spec.metrics]} metric(s), got ${metrics}`,
    });
  }
  if (!fits(spec.dimensions, dimensions)) {
    issues.push({
      path: 'query.dimensions',
      message: `expected ${CARDINALITY_TEXT[spec.dimensions]} dimension(s), got ${dimensions}`,
    });
  }
  if (spec.time === 'required' && query.time?.grain === undefined) {
    issues.push({ path: 'query.time', message: 'this widget needs a time range with a grain' });
  }
  if (spec.time === 'none' && query.time !== undefined) {
    issues.push({ path: 'query.time', message: 'this widget does not use a time range' });
  }
  return issues;
}

export const WIDGET_QUERY_SPECS: Readonly<Record<CoreWidgetKey, QuerySpec>> = {
  kpi_card: { query: 'required', metrics: 'one', dimensions: 'none', time: 'optional' },
  table: { query: 'required', metrics: 'any', dimensions: 'any', time: 'optional' },
  bar_chart: { query: 'required', metrics: 'one_or_more', dimensions: 'one', time: 'optional' },
  line_chart: { query: 'required', metrics: 'one_or_more', dimensions: 'none', time: 'required' },
  /** A dimension-only query may feed a select control's choices. */
  filter_bar: { query: 'optional', metrics: 'none', dimensions: 'any', time: 'none' },
  text_block: { query: 'none', metrics: 'none', dimensions: 'none', time: 'none' },
};
