/**
 * Validation of a widget's options against its widget type's options schema (R1.31) belongs to
 * the widget registry in @tessera/widgets. The config module calls this function for every widget
 * on page save and treats the returned issues as validation errors. The default provider accepts
 * everything; the application wires the registry in by overriding the `WIDGET_OPTIONS_VALIDATOR`
 * provider with one that looks the widget type up and runs its options schema.
 */
export const WIDGET_OPTIONS_VALIDATOR = Symbol('WIDGET_OPTIONS_VALIDATOR');

export interface WidgetOptionsIssue {
  /** Path inside the widget's options object, dotted; empty for an issue about the widget type itself. */
  path: string;
  message: string;
}

export type WidgetOptionsValidator = (widgetType: string, options: unknown) => WidgetOptionsIssue[];

/** Accepts every widget type and every options object. Replaced by the widget registry's validator. */
export const passThroughWidgetOptionsValidator: WidgetOptionsValidator = () => [];
