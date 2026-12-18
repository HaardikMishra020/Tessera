import type { SemanticQueryInput } from '@tessera/schemas';
import { validateWidgetOptions, type CoreWidgetKey } from './options';
import { checkQuery, WIDGET_QUERY_SPECS } from './query-spec';

export interface WidgetIssue {
  /** Path inside the widget (`options.title`, `query.metrics`, `type`), dotted. */
  path: string;
  message: string;
}

/**
 * Validation of one widget against its core widget type (R1.31): the options against the type's
 * options schema and the semantic query against the type's query spec. The config API runs it for
 * every widget on page save and publish; the demo seed runs it before publishing its pages.
 */
export function validateWidget(
  type: string,
  options: unknown,
  query: SemanticQueryInput | undefined,
): WidgetIssue[] {
  const optionIssues = validateWidgetOptions(type, options).map((issue): WidgetIssue => ({
    path: issue.path === 'type' ? 'type' : `options.${issue.path}`,
    message: issue.message,
  }));
  if (optionIssues.some((i) => i.path === 'type')) return optionIssues;
  const spec = WIDGET_QUERY_SPECS[type as CoreWidgetKey];
  const queryIssues = spec ? checkQuery(spec, query) : [];
  return [...optionIssues, ...queryIssues];
}
