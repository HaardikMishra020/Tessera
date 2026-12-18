/**
 * Generated forms (Spec 02, R2.16; Spec 04, R4.7): `jsonSchemaForm` turns a JSON Schema (as
 * `z.toJSONSchema` produces it from a configuration object's Zod schema) plus its secret paths
 * into a field tree a form renders; `defaultsOf` gives the starting document and `getAt`/`setAt`
 * read and write values by dotted path. Used by the connector configuration form and the page
 * builder's widget options form. Pure: nothing here fetches or touches React.
 */

/** The mask the API puts in place of a secret value; sending it back keeps the stored secret. */
export const SECRET_MASK = '••••••••';

// ---------------------------------------------------------------------------------------------
// Dotted paths
// ---------------------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getAt(doc: unknown, path: string): unknown {
  if (path === '') return doc;
  let current: unknown = doc;
  for (const segment of path.split('.')) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

/** Returns a copy of `doc` with `value` at `path`; `undefined` removes the key. */
export function setAt(doc: unknown, path: string, value: unknown): unknown {
  if (path === '') return value;
  const [head, ...rest] = path.split('.');
  const base = isRecord(doc) ? { ...doc } : {};
  if (head === undefined) return base;
  if (rest.length === 0) {
    if (value === undefined) delete base[head];
    else base[head] = value;
    return base;
  }
  const child = setAt(base[head], rest.join('.'), value);
  if (isRecord(child) && Object.keys(child).length === 0 && value === undefined) delete base[head];
  else base[head] = child;
  return base;
}

// ---------------------------------------------------------------------------------------------
// JSON Schema to field tree
// ---------------------------------------------------------------------------------------------

interface FieldBase {
  /** Dotted path of the value inside the configuration document. */
  path: string;
  /** Last path segment. */
  name: string;
  /** Humanised name. */
  label: string;
  required: boolean;
  description?: string;
}

export interface StringField extends FieldBase {
  kind: 'string';
  secret: boolean;
  enumValues?: string[];
  multiline: boolean;
  default?: string;
}

export interface NumberField extends FieldBase {
  kind: 'number';
  integer: boolean;
  min?: number;
  max?: number;
  default?: number;
}

export interface BooleanField extends FieldBase {
  kind: 'boolean';
  default?: boolean;
}

export interface ObjectField extends FieldBase {
  kind: 'object';
  fields: FormField[];
}

export interface UnionVariant {
  value: string;
  label: string;
  /** The variant's fields without the discriminator. */
  fields: FormField[];
}

export interface UnionField extends FieldBase {
  kind: 'union';
  discriminator: string;
  variants: UnionVariant[];
  default?: Record<string, unknown>;
}

/** An object with free keys and scalar values (`z.record(z.string(), z.string())`). */
export interface RecordField extends FieldBase {
  kind: 'record';
  valueKind: 'string' | 'number';
}

/** An array of scalars. */
export interface ListField extends FieldBase {
  kind: 'list';
  itemKind: 'string' | 'number';
}

/** Anything the form cannot render as inputs: edited as JSON text. */
export interface JsonField extends FieldBase {
  kind: 'json';
  default?: unknown;
}

export type FormField =
  | StringField
  | NumberField
  | BooleanField
  | ObjectField
  | UnionField
  | RecordField
  | ListField
  | JsonField;

const ACRONYMS: Readonly<Record<string, string>> = {
  url: 'URL',
  id: 'ID',
  sql: 'SQL',
  api: 'API',
  gid: 'gid',
  ms: '(ms)',
};

/** `recordsPath` → "Records path", `idField` → "ID field", `statementTimeoutMs` → "Statement timeout (ms)". */
export function humanise(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map((w) => w.toLowerCase());
  return words
    .map((w, i) => {
      const acronym = ACRONYMS[w];
      if (acronym) return acronym;
      return i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w;
    })
    .join(' ');
}

function asSchema(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function typeOf(schema: Record<string, unknown>): string | null {
  const type = schema['type'];
  if (typeof type === 'string') return type;
  if (Array.isArray(type)) {
    const named = type.filter((t): t is string => typeof t === 'string' && t !== 'null');
    return named[0] ?? null;
  }
  return null;
}

function constOf(schema: Record<string, unknown>): string | null {
  if (typeof schema['const'] === 'string') return schema['const'];
  const values = schema['enum'];
  if (Array.isArray(values) && values.length === 1 && typeof values[0] === 'string')
    return values[0];
  return null;
}

function finiteOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) < Number.MAX_SAFE_INTEGER
    ? value
    : undefined;
}

/**
 * The branches of a `oneOf`/`anyOf` form a discriminated union when every branch is an object with
 * one common property that is a string constant in each; that property is the discriminator.
 */
function discriminatorOf(branches: Record<string, unknown>[]): string | null {
  if (branches.length === 0) return null;
  const first = asSchema(branches[0]?.['properties']);
  if (!first) return null;
  for (const candidate of Object.keys(first)) {
    const allConst = branches.every((branch) => {
      const properties = asSchema(branch['properties']);
      const property = properties ? asSchema(properties[candidate]) : null;
      return property !== null && constOf(property) !== null;
    });
    if (allConst) return candidate;
  }
  return null;
}

function scalarKind(schema: Record<string, unknown> | null): 'string' | 'number' | null {
  if (!schema) return null;
  const type = typeOf(schema);
  if (type === 'string') return 'string';
  if (type === 'number' || type === 'integer') return 'number';
  return null;
}

function fieldOf(
  name: string,
  path: string,
  schema: Record<string, unknown>,
  required: boolean,
  secrets: ReadonlySet<string>,
): FormField {
  const base: FieldBase = {
    path,
    name,
    label: humanise(name),
    required,
    ...(typeof schema['description'] === 'string' ? { description: schema['description'] } : {}),
  };
  const branches = (schema['oneOf'] ?? schema['anyOf']) as unknown;
  if (Array.isArray(branches)) {
    const objects = branches.map(asSchema).filter((b): b is Record<string, unknown> => b !== null);
    const discriminator = objects.length === branches.length ? discriminatorOf(objects) : null;
    if (discriminator) {
      const variants: UnionVariant[] = objects.map((branch) => {
        const properties = asSchema(branch['properties']) ?? {};
        const value = constOf(asSchema(properties[discriminator]) ?? {}) ?? '';
        return {
          value,
          label: humanise(value),
          fields: objectFields(
            path,
            { ...branch, properties: omit(properties, discriminator) },
            secrets,
          ),
        };
      });
      const fallback = isRecord(schema['default']) ? schema['default'] : undefined;
      return {
        ...base,
        kind: 'union',
        discriminator,
        variants,
        ...(fallback ? { default: fallback } : {}),
      };
    }
    return {
      ...base,
      kind: 'json',
      ...(schema['default'] !== undefined ? { default: schema['default'] } : {}),
    };
  }
  const type = typeOf(schema);
  switch (type) {
    case 'string': {
      const values = schema['enum'];
      const enumValues = Array.isArray(values)
        ? values.filter((v): v is string => typeof v === 'string')
        : undefined;
      return {
        ...base,
        kind: 'string',
        secret: secrets.has(path),
        ...(enumValues && enumValues.length > 0 ? { enumValues } : {}),
        multiline: name === 'sql' || name === 'text',
        ...(typeof schema['default'] === 'string' ? { default: schema['default'] } : {}),
      };
    }
    case 'integer':
    case 'number': {
      const min = finiteOrUndefined(schema['minimum']);
      const max = finiteOrUndefined(schema['maximum']);
      return {
        ...base,
        kind: 'number',
        integer: type === 'integer',
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(typeof schema['default'] === 'number' ? { default: schema['default'] } : {}),
      };
    }
    case 'boolean':
      return {
        ...base,
        kind: 'boolean',
        ...(typeof schema['default'] === 'boolean' ? { default: schema['default'] } : {}),
      };
    case 'array': {
      const itemKind = scalarKind(asSchema(schema['items']));
      if (itemKind) return { ...base, kind: 'list', itemKind };
      return { ...base, kind: 'json' };
    }
    case 'object': {
      const properties = asSchema(schema['properties']);
      if (properties && Object.keys(properties).length > 0)
        return { ...base, kind: 'object', fields: objectFields(path, schema, secrets) };
      const valueKind = scalarKind(asSchema(schema['additionalProperties']));
      if (valueKind) return { ...base, kind: 'record', valueKind };
      return { ...base, kind: 'json' };
    }
    default:
      return {
        ...base,
        kind: 'json',
        ...(schema['default'] !== undefined ? { default: schema['default'] } : {}),
      };
  }
}

function omit(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

function objectFields(
  parentPath: string,
  schema: Record<string, unknown>,
  secrets: ReadonlySet<string>,
): FormField[] {
  const properties = asSchema(schema['properties']) ?? {};
  const required = new Set(
    Array.isArray(schema['required'])
      ? schema['required'].filter((r): r is string => typeof r === 'string')
      : [],
  );
  return Object.entries(properties).map(([name, raw]) => {
    const path = parentPath === '' ? name : `${parentPath}.${name}`;
    return fieldOf(name, path, asSchema(raw) ?? {}, required.has(name), secrets);
  });
}

/**
 * The field tree of a generated form: the root object's properties in schema
 * order, nested objects as fieldsets, discriminated unions as a kind select with the chosen
 * variant's fields, records and arrays of scalars as key/value and list editors, secret paths
 * flagged so they render as password inputs, and anything else as a JSON text field.
 */
export function jsonSchemaForm(
  schema: Record<string, unknown>,
  secretFields: readonly string[] = [],
): FormField[] {
  return objectFields('', schema, new Set(secretFields));
}

/**
 * A starting document for the form: every default the schema declares, the first variant of a
 * required union without a default, and required nested objects recursively. Optional fields
 * without a default are left out so the connector's own defaults apply.
 */
export function defaultsOf(fields: readonly FormField[]): Record<string, unknown> {
  const doc: Record<string, unknown> = {};
  for (const field of fields) {
    switch (field.kind) {
      case 'string':
      case 'number':
      case 'boolean':
        if (field.default !== undefined) doc[field.name] = field.default;
        break;
      case 'json':
        if (field.default !== undefined) doc[field.name] = field.default;
        break;
      case 'object': {
        const nested = defaultsOf(field.fields);
        if (field.required || Object.keys(nested).length > 0) doc[field.name] = nested;
        break;
      }
      case 'union': {
        if (field.default) doc[field.name] = field.default;
        else if (field.required && field.variants[0])
          doc[field.name] = variantDefaults(field, field.variants[0]);
        break;
      }
      case 'record':
      case 'list':
        break;
    }
  }
  return doc;
}

/** The document of one union variant: the discriminator plus the variant's defaults. */
export function variantDefaults(field: UnionField, variant: UnionVariant): Record<string, unknown> {
  return { [field.discriminator]: variant.value, ...defaultsOf(variant.fields) };
}

/** Every secret path whose value is still the API's mask, i.e. not changed since it was loaded. */
export function maskedPaths(config: unknown, secretFields: readonly string[]): string[] {
  return secretFields.filter((path) => getAt(config, path) === SECRET_MASK);
}

/** Lists a field tree flat with the dotted path of every leaf, for tests and summaries. */
export function leafPaths(fields: readonly FormField[]): string[] {
  return fields.flatMap((field) => {
    if (field.kind === 'object') return leafPaths(field.fields);
    if (field.kind === 'union')
      return [
        `${field.path}.${field.discriminator}`,
        ...field.variants.flatMap((v) => leafPaths(v.fields)),
      ];
    return [field.path];
  });
}
