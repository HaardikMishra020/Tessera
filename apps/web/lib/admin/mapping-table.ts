import type { Transform } from '@tessera/schemas';

/**
 * Pure conversions between a mapping document (what `PUT .../parser` accepts, R1.22) and the rows
 * of the column table the mapping editor shows (R2.17). The table view and the JSON view edit the
 * same document, so these helpers must round-trip: everything the table does not understand (an
 * unknown target, a transform with bad parameters) is kept as it was and reported, never dropped.
 */

export interface MappingTargetField {
  key: string;
  name: string;
  type: string;
  required: boolean;
}

/** A mapping column as it may arrive from the JSON view: structurally a column, not yet validated. */
export interface MappingColumn {
  source: string | null;
  target: string;
  transforms?: unknown[];
}

export interface MappingLocale {
  decimal?: '.' | ',';
  dateFormat?: string;
  timezone?: string;
  currency?: string;
}

/**
 * A mapping document as edited: the schema's input shape with the parts the table reads kept
 * loose, so a half-typed document still renders rows. The API validates with `mappingParserSchema`.
 */
export interface MappingDocument {
  kind: 'mapping';
  entityType: string;
  skipRows?: number;
  columns: MappingColumn[];
  locale?: MappingLocale;
}

/** A transform the table can edit, or one it keeps untouched because its parameters do not fit. */
export type RowTransform =
  { ok: true; value: Transform } | { ok: false; raw: unknown; message: string };

export interface MappingRow {
  target: string;
  /** Null when the document names a target the entity type does not have. */
  field: MappingTargetField | null;
  source: string | null;
  transforms: RowTransform[];
}

export type TransformOp = Transform['op'];

export const TRANSFORM_OPS: readonly TransformOp[] = [
  'trim',
  'upper',
  'lower',
  'parse_date',
  'parse_number',
  'map_value',
  'default',
  'concat',
  'split',
];

export const TRANSFORM_LABELS: Readonly<Record<TransformOp, string>> = {
  trim: 'Trim',
  upper: 'Upper case',
  lower: 'Lower case',
  parse_date: 'Parse date',
  parse_number: 'Parse number',
  map_value: 'Map values',
  default: 'Default',
  concat: 'Concatenate',
  split: 'Split',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a parsed JSON value as a mapping document, keeping what has the right shape and filling
 * the rest with the given entity type. Columns that are not objects with a string target are
 * dropped: the table has no row to show them on and the API would refuse them anyway.
 */
export function coerceDocument(value: unknown, entityType: string): MappingDocument {
  const record = isRecord(value) ? value : {};
  const columns: MappingColumn[] = [];
  if (Array.isArray(record['columns'])) {
    for (const column of record['columns']) {
      if (!isRecord(column) || typeof column['target'] !== 'string') continue;
      const source = typeof column['source'] === 'string' ? column['source'] : null;
      columns.push({
        source,
        target: column['target'],
        ...(Array.isArray(column['transforms']) ? { transforms: column['transforms'] } : {}),
      });
    }
  }
  const locale = isRecord(record['locale']) ? coerceLocale(record['locale']) : undefined;
  return {
    kind: 'mapping',
    entityType: typeof record['entityType'] === 'string' ? record['entityType'] : entityType,
    ...(typeof record['skipRows'] === 'number' ? { skipRows: record['skipRows'] } : {}),
    columns,
    ...(locale ? { locale } : {}),
  };
}

function coerceLocale(value: Record<string, unknown>): MappingLocale {
  const locale: MappingLocale = {};
  if (value['decimal'] === '.' || value['decimal'] === ',') locale.decimal = value['decimal'];
  if (typeof value['dateFormat'] === 'string') locale.dateFormat = value['dateFormat'];
  if (typeof value['timezone'] === 'string') locale.timezone = value['timezone'];
  if (typeof value['currency'] === 'string') locale.currency = value['currency'];
  return locale;
}

type Decoded = { ok: true; value: Transform } | { ok: false; message: string };

const THOUSANDS = new Set([',', '.', ' ', "'", '']);

function optionalString(record: Record<string, unknown>, key: string): string | undefined | false {
  const v = record[key];
  return v === undefined ? undefined : typeof v === 'string' ? v : false;
}

/**
 * Reads a transform far enough for its mini form to render: the op must be known and each
 * parameter must have the right type. Lengths, enums and emptiness are the API's to judge
 * (`transformSchema`), so a value the user is still typing keeps its form instead of turning into
 * an error. A parameter of the wrong type, or an unknown op, is reported and kept as raw JSON.
 */
function decodeTransform(raw: unknown): Decoded {
  if (!isRecord(raw) || typeof raw['op'] !== 'string')
    return { ok: false, message: 'not a transform object with an op' };
  const op = raw['op'];
  const bad = (param: string, expected: string): Decoded => ({
    ok: false,
    message: `${op}: ${param} must be ${expected}`,
  });
  switch (op) {
    case 'trim':
    case 'upper':
    case 'lower':
      return { ok: true, value: { op } };
    case 'parse_date': {
      const format = optionalString(raw, 'format');
      const timezone = optionalString(raw, 'timezone');
      if (format === false) return bad('format', 'a string');
      if (timezone === false) return bad('timezone', 'a string');
      return {
        ok: true,
        value: { op, format: format ?? '', ...(timezone === undefined ? {} : { timezone }) },
      };
    }
    case 'parse_number': {
      const decimal = raw['decimal'] ?? '.';
      const thousands = raw['thousands'];
      if (decimal !== '.' && decimal !== ',') return bad('decimal', '"." or ","');
      if (thousands !== undefined && !(typeof thousands === 'string' && THOUSANDS.has(thousands)))
        return bad('thousands', 'one of , . space apostrophe or empty');
      return {
        ok: true,
        value: {
          op,
          decimal,
          ...(thousands === undefined
            ? {}
            : { thousands: thousands as ',' | '.' | ' ' | "'" | '' }),
        },
      };
    }
    case 'map_value': {
      const map = raw['map'];
      if (!isRecord(map) || Object.values(map).some((v) => typeof v !== 'string'))
        return bad('map', 'an object of strings');
      const fallback = optionalString(raw, 'default');
      if (fallback === false) return bad('default', 'a string');
      const caseInsensitive = raw['caseInsensitive'] ?? true;
      if (typeof caseInsensitive !== 'boolean') return bad('caseInsensitive', 'true or false');
      return {
        ok: true,
        value: {
          op,
          map: map as Record<string, string>,
          caseInsensitive,
          ...(fallback === undefined ? {} : { default: fallback }),
        },
      };
    }
    case 'default': {
      const value = raw['value'];
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
        return bad('value', 'text, a number or true/false');
      return { ok: true, value: { op, value } };
    }
    case 'concat': {
      const columns = raw['columns'];
      if (!Array.isArray(columns) || columns.some((c) => typeof c !== 'string'))
        return bad('columns', 'a list of column names');
      const separator = optionalString(raw, 'separator');
      if (separator === false) return bad('separator', 'a string');
      return { ok: true, value: { op, columns: columns as string[], separator: separator ?? ' ' } };
    }
    case 'split': {
      const separator = optionalString(raw, 'separator');
      const index = raw['index'];
      if (separator === false || separator === undefined) return bad('separator', 'a string');
      if (typeof index !== 'number' || !Number.isInteger(index))
        return bad('index', 'a whole number');
      return { ok: true, value: { op, separator, index } };
    }
    default:
      return {
        ok: false,
        message: `unknown transform op "${op}"; known: ${TRANSFORM_OPS.join(', ')}`,
      };
  }
}

function toRowTransform(raw: unknown): RowTransform {
  const decoded = decodeTransform(raw);
  return decoded.ok ? decoded : { ok: false, raw, message: decoded.message };
}

/**
 * One row per field of the entity type, in the type's order, then one row per target the
 * document names that the type does not have (kept so saving reports them rather than losing
 * them). A field the document does not map has a null source and no transforms.
 */
export function documentToRows(
  document: MappingDocument,
  fields: readonly MappingTargetField[],
): MappingRow[] {
  const byTarget = new Map<string, MappingColumn>();
  for (const column of document.columns) {
    // The schema refuses a target mapped twice; the table shows the first and the JSON view the rest.
    if (!byTarget.has(column.target)) byTarget.set(column.target, column);
  }
  const rows: MappingRow[] = fields.map((field) => {
    const column = byTarget.get(field.key);
    byTarget.delete(field.key);
    return {
      target: field.key,
      field,
      source: column?.source ?? null,
      transforms: (column?.transforms ?? []).map(toRowTransform),
    };
  });
  for (const column of byTarget.values()) {
    rows.push({
      target: column.target,
      field: null,
      source: column.source,
      transforms: (column.transforms ?? []).map(toRowTransform),
    });
  }
  return rows;
}

/** A row takes part in the mapping when it has a source or a transform that can produce a value. */
export function rowIsMapped(row: MappingRow): boolean {
  return row.source !== null || row.transforms.length > 0;
}

/**
 * The document the rows stand for: mapped rows become columns in row order; `kind`, `entityType`,
 * `skipRows` and `locale` come from `base`. Transforms the table could not read go back as they
 * were, so the API reports them with their path.
 */
export function rowsToDocument(
  rows: readonly MappingRow[],
  base: MappingDocument,
): MappingDocument {
  return {
    ...base,
    columns: rows.filter(rowIsMapped).map((row) => ({
      source: row.source,
      target: row.target,
      transforms: row.transforms.map((t) => (t.ok ? t.value : t.raw)),
    })),
  };
}

/** The problems the table found in a document, for a notice above it. */
export function rowIssues(rows: readonly MappingRow[]): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  for (const row of rows) {
    if (row.field === null) {
      issues.push({ path: row.target, message: 'not a field of this entity type' });
    }
    row.transforms.forEach((t, i) => {
      if (!t.ok) issues.push({ path: `${row.target}.transforms[${i}]`, message: t.message });
    });
  }
  return issues;
}

/** The sample column whose name matches the field's key or name, ignoring case; null when none. */
export function suggestSource(
  field: MappingTargetField,
  sampleColumns: readonly string[],
): string | null {
  const key = field.key.toLowerCase();
  const name = field.name.toLowerCase();
  const normalised = (column: string) => column.trim().toLowerCase();
  return (
    sampleColumns.find((c) => normalised(c) === key) ??
    sampleColumns.find((c) => normalised(c) === name) ??
    sampleColumns.find((c) => normalised(c).replace(/[\s-]+/g, '_') === key) ??
    null
  );
}

/** The first transform a field of this type usually needs: dates and numbers parsed, text trimmed. */
export function defaultTransforms(fieldType: string, locale: MappingLocale): Transform[] {
  if (fieldType === 'date' || fieldType === 'timestamp') {
    return [{ op: 'parse_date', format: locale.dateFormat ?? 'yyyy-MM-dd' }];
  }
  if (['money', 'quantity', 'integer', 'decimal'].includes(fieldType)) {
    return [{ op: 'parse_number', decimal: locale.decimal ?? '.' }];
  }
  return [{ op: 'trim' }];
}

/**
 * A starting document for an entity type with no mapping yet: every field, fed by the sample
 * column that matches it when one does, with the transform its type calls for.
 */
export function starterDocument(
  entityType: string,
  fields: readonly MappingTargetField[],
  sampleColumns: readonly string[],
  locale: Required<Pick<MappingLocale, 'decimal' | 'dateFormat' | 'timezone'>> &
    Pick<MappingLocale, 'currency'>,
): MappingDocument {
  return {
    kind: 'mapping',
    entityType,
    skipRows: 0,
    columns: fields.map((field) => ({
      source: suggestSource(field, sampleColumns),
      target: field.key,
      transforms: defaultTransforms(field.type, locale),
    })),
    locale,
  };
}

/** A fresh transform of the given op with the parameters its schema requires. */
export function newTransform(op: TransformOp, locale: MappingLocale): Transform {
  switch (op) {
    case 'trim':
    case 'upper':
    case 'lower':
      return { op };
    case 'parse_date':
      return { op, format: locale.dateFormat ?? 'yyyy-MM-dd' };
    case 'parse_number':
      return { op, decimal: locale.decimal ?? '.' };
    case 'map_value':
      return { op, map: {}, caseInsensitive: true };
    case 'default':
      return { op, value: '' };
    case 'concat':
      return { op, columns: [], separator: ' ' };
    case 'split':
      return { op, separator: ',', index: 0 };
  }
}
