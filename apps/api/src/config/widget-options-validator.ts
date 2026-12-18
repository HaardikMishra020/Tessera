import type { SemanticQueryInput } from '@tessera/schemas';
import { validateWidget, type WidgetIssue } from '@tessera/widgets/schemas';

/**
 * Validation of a widget against its widget type (R1.31): the options against the type's options
 * schema and the semantic query against the type's query spec. The config module calls this for
 * every widget on page save and publish and treats the issues as validation errors. Only the
 * React-free `@tessera/widgets/schemas` subpath is imported here; the API never loads components.
 */
export const WIDGET_OPTIONS_VALIDATOR = Symbol('WIDGET_OPTIONS_VALIDATOR');

export type WidgetOptionsIssue = WidgetIssue;

export type WidgetOptionsValidator = (
  widgetType: string,
  options: unknown,
  query: SemanticQueryInput | undefined,
) => WidgetOptionsIssue[];

/** The core registry's validator: options schema plus query spec of the widget type. */
export const registryWidgetValidator: WidgetOptionsValidator = validateWidget;

/** Accepts every widget. For tests of the config module that are not about widgets. */
export const passThroughWidgetOptionsValidator: WidgetOptionsValidator = () => [];
