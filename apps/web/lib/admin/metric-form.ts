/**
 * Pure helpers of the dimension and metric forms (Spec 09, R9.10 to R9.13). The aggregation table
 * is the semantic layer's own (`SUPPORTED_AGGREGATIONS`), so the form offers what the server
 * accepts; the server still validates every save.
 */
import {
  SUPPORTED_AGGREGATIONS,
  SEMANTIC_FIELD_TYPES,
  type SemanticFieldType,
} from '@tessera/schemas';
import { withOptional } from './forms';

/** An entity type as the pickers see it (`GET /semantic/model`). */
export interface PickerEntityType {
  key: string;
  name: string;
  fields: { key: string; name: string; type: string }[];
}

export interface PickerRef {
  key: string;
  name: string;
}

export interface DimensionDoc {
  key: string;
  name: string;
  entityType: string;
  field: string;
}

export interface FilterDoc {
  ref: string;
  op: string;
  value?: unknown;
}

export interface FormatDoc {
  kind: string;
  currency?: string;
  decimals?: number;
}

export interface AggregateMetricDoc {
  key: string;
  name: string;
  entityType?: string;
  aggregation?: string;
  field?: string;
  filters?: FilterDoc[];
  format?: FormatDoc;
}

export interface FormulaMetricDoc {
  key: string;
  name: string;
  formula: string;
  format?: FormatDoc;
}

export type MetricDoc = AggregateMetricDoc | FormulaMetricDoc;

export function isFormula(doc: MetricDoc): doc is FormulaMetricDoc {
  return typeof (doc as { formula?: unknown }).formula === 'string';
}

function isFieldType(type: string): type is SemanticFieldType {
  return (SEMANTIC_FIELD_TYPES as readonly string[]).includes(type);
}

/** Whether a field of `type` accepts `aggregation`. */
export function supportsAggregation(type: string, aggregation: string): boolean {
  if (!isFieldType(type)) return false;
  return (SUPPORTED_AGGREGATIONS[type] as readonly string[]).includes(aggregation);
}

/** Whether `aggregation` needs a field: every one but `count`. */
export function needsField(aggregation: string | undefined): boolean {
  return Boolean(aggregation) && aggregation !== 'count';
}

/** The fields `aggregation` accepts; none for `count`, which takes no field (R9.11). */
export function fieldsForAggregation<F extends { type: string }>(
  fields: readonly F[],
  aggregation: string | undefined,
): F[] {
  if (!aggregation || !needsField(aggregation)) return [];
  return fields.filter((f) => supportsAggregation(f.type, aggregation));
}

/** The entity type `key` names, if the pickers know it. */
export function entityTypeOf(
  types: readonly PickerEntityType[],
  key: string | undefined,
): PickerEntityType | undefined {
  return types.find((t) => t.key === key);
}

/** Switches between an aggregate and a formula, keeping the key, name and format. */
export function switchMetricKind(doc: MetricDoc, kind: 'aggregate' | 'formula'): MetricDoc {
  if (kind === (isFormula(doc) ? 'formula' : 'aggregate')) return doc;
  const base: Record<string, unknown> = { ...doc };
  for (const member of ['formula', 'entityType', 'aggregation', 'field', 'filters'])
    delete base[member];
  const kept = base as { key: string; name: string; format?: FormatDoc };
  return kind === 'formula'
    ? { ...kept, formula: '' }
    : { ...kept, entityType: '', aggregation: 'count' };
}

/**
 * Sets the aggregation, dropping the field when the new one takes none or does not accept the
 * current field's type.
 */
export function setAggregation(
  doc: AggregateMetricDoc,
  aggregation: string,
  type: PickerEntityType | undefined,
): AggregateMetricDoc {
  const next = { ...doc, aggregation };
  const field = type?.fields.find((f) => f.key === doc.field);
  const keep = needsField(aggregation) && (!field || supportsAggregation(field.type, aggregation));
  return keep ? next : withOptional(next, 'field', undefined);
}

/** Sets the entity type, dropping a field the new type does not have. */
export function setMetricEntityType(
  doc: AggregateMetricDoc,
  entityType: string,
  types: readonly PickerEntityType[],
): AggregateMetricDoc {
  const next = { ...doc, entityType };
  const type = entityTypeOf(types, entityType);
  const has = type?.fields.some((f) => f.key === doc.field) ?? false;
  return has ? next : withOptional(next, 'field', undefined);
}

/** Inserts `insert` into `text` over the selection `start`–`end`; returns the text and the new cursor. */
export function insertAtCursor(
  text: string,
  insert: string,
  start: number,
  end: number = start,
): { text: string; cursor: number } {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  return { text: text.slice(0, from) + insert + text.slice(to), cursor: from + insert.length };
}

export type FilterValueShape = 'none' | 'list' | 'range' | 'single';

/** The value input a filter operator needs (R9.12). */
export function filterValueShape(op: string): FilterValueShape {
  if (op === 'is_null' || op === 'is_not_null') return 'none';
  if (op === 'in') return 'list';
  if (op === 'between') return 'range';
  return 'single';
}

export const FILTER_OP_LABELS: Readonly<Record<string, string>> = {
  eq: 'equals',
  neq: 'does not equal',
  in: 'is one of',
  between: 'is between',
  contains: 'contains',
  is_null: 'is empty',
  is_not_null: 'is not empty',
  gt: 'greater than',
  gte: 'at least',
  lt: 'less than',
  lte: 'at most',
};

/**
 * A typed value from text: a plain number becomes a number, anything else stays text. Numbers
 * with a leading zero (codes such as `007`) stay text.
 */
export function parseFilterValue(text: string): string | number {
  const trimmed = text.trim();
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return text;
}

export function formatFilterValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Changes a filter's operator and reshapes its value to fit (R9.12). */
export function setFilterOp(filter: FilterDoc, op: string): FilterDoc {
  const shape = filterValueShape(op);
  const { value } = filter;
  const values = Array.isArray(value) ? (value as unknown[]) : value === undefined ? [] : [value];
  const next: FilterDoc = { ...filter, op };
  switch (shape) {
    case 'none':
      return withOptional(next, 'value', undefined);
    case 'list':
      return { ...next, value: values };
    case 'range':
      return { ...next, value: [values[0] ?? '', values[1] ?? ''] };
    case 'single':
      return { ...next, value: values[0] ?? '' };
  }
}

/** Sets the format kind; only money keeps a currency. An empty kind removes the format. */
export function setFormatKind(format: FormatDoc | undefined, kind: string): FormatDoc | undefined {
  if (!kind) return undefined;
  const next: FormatDoc = { ...format, kind };
  return kind === 'money' ? next : withOptional(next, 'currency', undefined);
}

/** The key a dimension on `entityType`.`field` is suggested to have (R9.10). */
export function suggestDimensionKey(entityType: string, field: string): string {
  return entityType && field ? `${entityType}.${field}` : '';
}

/**
 * Applies an entity type or field change to a dimension. The key follows the suggestion while
 * the person has not typed their own (it is empty or still the previous suggestion), and the name
 * is filled from the field's name while it is empty or still the previous field's name.
 */
export function updateDimension(
  doc: DimensionDoc,
  change: { entityType?: string; field?: string },
  types: readonly PickerEntityType[],
): DimensionDoc {
  const entityType = change.entityType ?? doc.entityType;
  let field = change.field ?? doc.field;
  const type = entityTypeOf(types, entityType);
  if (change.entityType !== undefined && change.entityType !== doc.entityType) {
    if (!type?.fields.some((f) => f.key === field)) field = '';
  }
  const previousKey = suggestDimensionKey(doc.entityType, doc.field);
  const key =
    !doc.key || doc.key === previousKey ? suggestDimensionKey(entityType, field) : doc.key;
  const previousName =
    entityTypeOf(types, doc.entityType)?.fields.find((f) => f.key === doc.field)?.name ?? '';
  const fieldName = type?.fields.find((f) => f.key === field)?.name ?? '';
  const name = !doc.name || doc.name === previousName ? fieldName : doc.name;
  return { ...doc, key, name, entityType, field };
}
