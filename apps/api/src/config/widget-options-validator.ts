import type { SemanticQueryInput } from '@tessera/schemas';
import {
  checkQuery,
  validateWidgetOptions,
  WIDGET_QUERY_SPECS,
  type CoreWidgetKey,
} from '@tessera/widgets/schemas';

/**
 * Validation of a widget against its widget type (R1.31): the options against the type's options
 * schema and the semantic query against the type's query spec. The config module calls this for
 * every widget on page save and publish and treats the issues as validation errors. Only the
 * React-free `@tessera/widgets/schemas` subpath is imported here; the API never loads components.
 */
export const WIDGET_OPTIONS_VALIDATOR = Symbol('WIDGET_OPTIONS_VALIDATOR');

export interface WidgetOptionsIssue {
  /** Path inside the widget (`options.title`, `query.metrics`, `type`), dotted. */
  path: string;
  message: string;
}

export type WidgetOptionsValidator = (
  widgetType: string,
  options: unknown,
  query: SemanticQueryInput | undefined,
) => WidgetOptionsIssue[];

/** The core registry's validator: options schema plus query spec of the widget type. */
export const registryWidgetValidator: WidgetOptionsValidator = (type, options, query) => {
  const optionIssues = validateWidgetOptions(type, options).map((issue): WidgetOptionsIssue => ({
    path: issue.path === 'type' ? 'type' : `options.${issue.path}`,
    message: issue.message,
  }));
  if (optionIssues.some((i) => i.path === 'type')) return optionIssues;
  const spec = WIDGET_QUERY_SPECS[type as CoreWidgetKey];
  const queryIssues = spec ? checkQuery(spec, query) : [];
  return [...optionIssues, ...queryIssues];
};

/** Accepts every widget. For tests of the config module that are not about widgets. */
export const passThroughWidgetOptionsValidator: WidgetOptionsValidator = () => [];
