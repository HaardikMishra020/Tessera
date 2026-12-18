import {
  MASKED,
  redactSensitive,
  type LoadedModule,
  type TenantContributions,
} from '@tessera/core';
import type { EntityTypeRow, SemanticDefinitionRow } from '@tessera/db';
import type { ProposalKind, ProposalObjectKind } from '@tessera/schemas';
import { WIDGET_OPTION_SCHEMAS, WIDGET_QUERY_SPECS } from '@tessera/widgets/schemas';
import { z } from 'zod';

/**
 * What the configuration assistant tells the model (Spec 06, R6.10). Everything here is pure: the
 * service reads the tenant's own configuration inside its tenant scope and passes it in, so the
 * context can only ever hold that tenant's entity types, definitions, widget types, page and menu
 * keys and, for a mapping, up to 20 of its sample records with sensitive columns removed. Source
 * configuration, credentials, users, roles and audit rows are never read for it.
 */

export const MAX_SAMPLE_RECORDS = 20;
export const PROPOSAL_SCHEMA_NAME = 'tessera_proposal';

/** The instruction for every kind but a mapping. The administrator's words come last. */
export function configInstruction(
  kind: ProposalKind,
  allowed: readonly ProposalObjectKind[],
  request: string,
): string {
  const kinds = allowed.join(', ');
  const companions =
    kind === 'auto'
      ? ' When a page needs a metric or dimension that does not exist, propose it as well.'
      : '';
  return [
    `Propose configuration for one tenant of a data platform from the administrator's request below. Propose only objects of these kinds: ${kinds}.`,
    `Use only the entity types, fields, dimensions, metrics, widget types and permission keys listed in the context.${companions}`,
    "Each widget's options must fit its widget type's options schema, and its query must fit the widget type's query needs.",
    'Never propose permissions, roles, modules, schedules, users or secrets.',
    'Write option values, filter values and filter defaults as JSON text. Explain the proposal in one or two sentences.',
    `Request: ${request}`,
  ].join('\n');
}

/** The instruction for a mapping suggestion (R6.18). */
export function mappingInstruction(
  entityType: string,
  sourceName: string,
  request: string,
): string {
  return [
    `Propose a mapping parser that maps the sample records of the data source "${sourceName}" in the context to the fields of entity type "${entityType}".`,
    'Map each field from the column that holds it, add transforms where values need cleaning or converting, and leave out fields no column holds. Use only column names that appear in the samples.',
    'Explain the mapping in one or two sentences.',
    `Request: ${request.length > 0 ? request : 'Suggest a mapping.'}`,
  ].join('\n');
}

export interface WidgetTypeInfo {
  key: string;
  name?: string;
  description?: string;
  /** What the widget needs from its query: metrics, dimensions and time. */
  query?: unknown;
  /** The options schema as JSON Schema. */
  options?: unknown;
  /** The module that contributes it; absent for core widget types. */
  module?: string;
}

function jsonSchemaOf(schema: unknown): unknown {
  if (!(schema instanceof z.ZodType)) return undefined;
  try {
    return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  } catch {
    return undefined;
  }
}

/** Core widget types plus those of the tenant's enabled modules (R6.2, R6.10). */
export function widgetTypesFor(
  loaded: readonly LoadedModule[],
  contributions: TenantContributions,
): WidgetTypeInfo[] {
  const core: WidgetTypeInfo[] = Object.entries(WIDGET_OPTION_SCHEMAS).map(([key, schema]) => ({
    key,
    query: WIDGET_QUERY_SPECS[key as keyof typeof WIDGET_QUERY_SPECS],
    options: jsonSchemaOf(schema),
  }));
  const fromModules: WidgetTypeInfo[] = loaded.flatMap(({ manifest }) =>
    contributions.isModuleEnabled(manifest.key)
      ? (manifest.widgetTypes ?? [])
          .filter((w) => contributions.allowsWidgetType(w.key))
          .map((w): WidgetTypeInfo => {
            const d = w as {
              key: string;
              name?: unknown;
              description?: unknown;
              querySpec?: unknown;
              optionsSchema?: unknown;
            };
            return {
              key: d.key,
              module: manifest.key,
              ...(typeof d.name === 'string' ? { name: d.name } : {}),
              ...(typeof d.description === 'string' ? { description: d.description } : {}),
              ...(d.querySpec !== undefined ? { query: d.querySpec } : {}),
              ...(d.optionsSchema !== undefined ? { options: jsonSchemaOf(d.optionsSchema) } : {}),
            };
          })
      : [],
  );
  const seen = new Set(core.map((w) => w.key));
  return [...core, ...fromModules.filter((w) => !seen.has(w.key))];
}

function entityTypeContext(row: EntityTypeRow) {
  const d = row.definition;
  return {
    key: d.key,
    name: d.name,
    ...(d.description ? { description: d.description } : {}),
    ...(d.timeField ? { timeField: d.timeField } : {}),
    naturalKey: d.naturalKey,
    fields: d.fields.map((f) => ({
      key: f.key,
      name: f.name,
      type: f.type,
      ...(f.required ? { required: true } : {}),
      ...(f.referenceTo ? { referenceTo: f.referenceTo } : {}),
      ...(f.currency ? { currency: f.currency } : {}),
      ...(f.unit ? { unit: f.unit } : {}),
      ...(f.options && f.options.values.length > 0 ? { values: f.options.values } : {}),
    })),
  };
}

export interface ConfigContextInput {
  entityTypes: readonly EntityTypeRow[];
  definitions: readonly SemanticDefinitionRow[];
  widgetTypes: readonly WidgetTypeInfo[];
  pages: ReadonlyArray<{ key: string; title: string }>;
  menus: readonly string[];
  /** Permission keys a proposed page may name as its `permission` (R6.12). */
  pagePermissions: readonly string[];
}

export interface BuiltContext {
  text: string;
  summary: Record<string, unknown>;
}

export function configContext(input: ConfigContextInput): BuiltContext {
  const active = input.entityTypes.filter((t) => t.status === 'active');
  const dimensions = input.definitions.filter((d) => d.kind === 'dimension');
  const metrics = input.definitions.filter((d) => d.kind === 'metric');
  const body = {
    entityTypes: active.map(entityTypeContext),
    dimensions: dimensions.map((d) => d.definition),
    metrics: metrics.map((d) => d.definition),
    widgetTypes: input.widgetTypes,
    existingPages: input.pages,
    existingMenus: input.menus,
    pagePermissions: input.pagePermissions,
    grid: { columns: 12 },
  };
  const text = JSON.stringify(body);
  return {
    text,
    summary: {
      entityTypes: active.map((t) => t.key),
      dimensions: dimensions.map((d) => d.key),
      metrics: metrics.map((d) => d.key),
      widgetTypes: input.widgetTypes.map((w) => w.key),
      pages: input.pages.map((p) => p.key),
      menus: [...input.menus],
      characters: text.length,
    },
  };
}

/** Lower snake case of a column or field name, to match a column to a sensitive field. */
export function normaliseName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Encrypted secret tokens and the read-side mask: never sent, whatever field they sit in. */
const SECRET_VALUE = /enc:v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:/;

function scrubSecrets(value: unknown): unknown {
  if (typeof value === 'string')
    return SECRET_VALUE.test(value) || value.includes(MASKED) ? '[redacted]' : value;
  if (Array.isArray(value)) return value.map(scrubSecrets);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubSecrets(v)]));
  return value;
}

export interface SampleSet {
  samples: Array<Record<string, unknown>>;
  /** Every column seen in the samples, before redaction. */
  columns: string[];
  /** Columns left out because they hold a field the entity type marks sensitive (R3.7). */
  redacted: string[];
}

/**
 * Up to 20 raw payloads as samples. A column is dropped when its name, normalised, is the key or
 * the name of a field the target entity type marks `sensitive`; values carrying a secret token are
 * replaced. Payloads that are not objects (a stored file) give no sample.
 */
export function sampleRecords(payloads: readonly unknown[], target: EntityTypeRow): SampleSet {
  const records = payloads
    .filter(
      (p): p is Record<string, unknown> => p !== null && typeof p === 'object' && !Array.isArray(p),
    )
    .slice(0, MAX_SAMPLE_RECORDS);
  const columns = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const sensitive = new Set(
    target.definition.fields
      .filter((f) => f.sensitive === true)
      .flatMap((f) => [normaliseName(f.key), normaliseName(f.name)]),
  );
  const redacted = columns.filter((c) => sensitive.has(normaliseName(c)));
  const samples = redactSensitive(
    records,
    redacted.map((key) => ({ key, sensitive: true })),
  ).map((r) => scrubSecrets(r) as Record<string, unknown>);
  return { samples, columns, redacted };
}

export interface MappingContextInput {
  source: { id: string; name: string; connector: string };
  target: EntityTypeRow;
  samples: SampleSet;
  runId: string;
}

export function mappingContext(input: MappingContextInput): BuiltContext {
  const visibleColumns = input.samples.columns.filter((c) => !input.samples.redacted.includes(c));
  const body = {
    source: { name: input.source.name, connector: input.source.connector },
    targetEntityType: entityTypeContext(input.target),
    columns: visibleColumns,
    sampleRecords: input.samples.samples,
    transformOps: {
      trim: 'remove surrounding spaces',
      upper: 'upper case',
      lower: 'lower case',
      parse_date: 'format (Unicode pattern such as dd/MM/yyyy), timezone',
      parse_number: 'decimal, thousands',
      map_value: 'map (pairs from, to), default, caseInsensitive',
      default: 'value when empty',
      concat: 'columns appended after the value, separator',
      split: 'separator, index',
    },
  };
  const text = JSON.stringify(body);
  return {
    text,
    summary: {
      source: input.source,
      entityType: input.target.key,
      runId: input.runId,
      sampleRecords: input.samples.samples.length,
      columns: visibleColumns,
      redactedColumns: input.samples.redacted,
      characters: text.length,
    },
  };
}
