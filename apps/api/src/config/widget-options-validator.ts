import type { ModuleManifest } from '@tessera/core';
import type { SemanticQueryInput } from '@tessera/schemas';
import {
  createWidgetValidator,
  validateWidget,
  widgetTypeSchemasOf,
  type WidgetIssue,
} from '@tessera/widgets/schemas';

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

/**
 * The core widget types plus every widget type the loaded modules contribute through their
 * manifests (Spec 06, R6.2): a module's main entry carries each type's options schema and query
 * spec without React, so a page seeded by or saved with a module widget validates here. Whether
 * the tenant may use a module's type is checked separately, against its enabled modules.
 */
export function moduleWidgetValidator(
  manifests: readonly ModuleManifest[],
): WidgetOptionsValidator {
  return createWidgetValidator(widgetTypeSchemasOf(manifests.flatMap((m) => m.widgetTypes ?? [])));
}

/** Accepts every widget. For tests of the config module that are not about widgets. */
export const passThroughWidgetOptionsValidator: WidgetOptionsValidator = () => [];
