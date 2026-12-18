/**
 * The React-free half of a widget type: what the API needs to validate a widget of that type
 * (Spec 06, R6.2; ADR 0011). A module's main entry contributes widget types in this shape through
 * its manifest, so the API and the worker can load the manifest without React; the module's web
 * entry (`<package>/web`) adds the component and examples (`WidgetTypeDefinition`).
 */
import type { z } from 'zod';
import type { SemanticQueryInput } from '@tessera/schemas';
import { WIDGET_OPTION_SCHEMAS } from './options';
import { checkQuery, WIDGET_QUERY_SPECS, type QuerySpec } from './query-spec';
import type { WidgetIssue } from './validate';

export interface WidgetTypeSchema<TOptions = unknown> {
  /** Lower snake case; the `type` a widget instance names. */
  key: string;
  name: string;
  description?: string | undefined;
  optionsSchema: z.ZodType<TOptions>;
  querySpec: QuerySpec;
  /**
   * Grid cells a new instance takes when a builder adds it to a page (columns of 12, rows). A
   * builder falls back to its own default when a type leaves this out.
   */
  defaultSize?: { w: number; h: number } | undefined;
}

/** Validates one widget instance: `(type, options, query) => issues`. */
export type WidgetValidator = (
  type: string,
  options: unknown,
  query: SemanticQueryInput | undefined,
) => WidgetIssue[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Whether a manifest contribution carries what validation needs (an options schema and a query spec). */
export function isWidgetTypeSchema(value: unknown): value is WidgetTypeSchema {
  if (!isRecord(value)) return false;
  const schema = value['optionsSchema'];
  return (
    typeof value['key'] === 'string' &&
    isRecord(schema) &&
    typeof schema['safeParse'] === 'function' &&
    isRecord(value['querySpec'])
  );
}

/**
 * A validator over the core widget types plus the given ones, for example the widget types of the
 * modules a host loaded. A core key is always validated by the core schema, so a module that
 * re-contributes a core type (the core BI module does) changes nothing; the first of two modules
 * contributing the same key wins.
 */
export function createWidgetValidator(types: readonly WidgetTypeSchema[] = []): WidgetValidator {
  const schemas = new Map<string, { optionsSchema: z.ZodType; querySpec: QuerySpec }>();
  for (const [key, optionsSchema] of Object.entries(WIDGET_OPTION_SCHEMAS)) {
    const querySpec = (WIDGET_QUERY_SPECS as Readonly<Record<string, QuerySpec>>)[key];
    if (querySpec) schemas.set(key, { optionsSchema, querySpec });
  }
  for (const type of types) {
    if (!schemas.has(type.key))
      schemas.set(type.key, { optionsSchema: type.optionsSchema, querySpec: type.querySpec });
  }
  return (type, options, query) => {
    const known = schemas.get(type);
    if (!known) return [{ path: 'type', message: `unknown widget type "${type}"` }];
    const parsed = known.optionsSchema.safeParse(options ?? {});
    const optionIssues: WidgetIssue[] = parsed.success
      ? []
      : parsed.error.issues.map((issue) => ({
          path: `options.${issue.path.map(String).join('.')}`,
          message: issue.message,
        }));
    return [...optionIssues, ...checkQuery(known.querySpec, query)];
  };
}

/** The widget types among a list of manifest contributions; anything without a schema is skipped. */
export function widgetTypeSchemasOf(contributions: readonly unknown[]): WidgetTypeSchema[] {
  return contributions.filter(isWidgetTypeSchema);
}
