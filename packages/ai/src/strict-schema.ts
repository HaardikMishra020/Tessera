import { InvariantError } from '@tessera/core';

/**
 * JSON Schema in the strict shape both providers' constrained decoding accepts (ADR 0010, item 3):
 * every object lists every property in `required` and has `additionalProperties: false`; a property
 * that was optional becomes a union with `null`. Validation-only keywords the providers reject or
 * ignore (bounds, lengths, patterns, formats) are moved into the description: the caller's Zod
 * schema still enforces them after decoding (R3.3).
 *
 * `dropNulls(value, original)` reverses the optional-to-null step against the ORIGINAL schema, so a
 * model's `null` for an optional field becomes an absent key before Zod sees it, while a field the
 * original schema itself allows to be null keeps its null.
 */

export type JsonSchema = Record<string, unknown>;

/** Keywords moved into the description rather than sent (the caller's Zod schema enforces them). */
const CONSTRAINT_KEYWORDS = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
] as const;
/** Keywords dropped without a trace: annotations that only add tokens. */
const DROPPED_KEYWORDS = [
  '$schema',
  '$id',
  'default',
  'examples',
  'readOnly',
  'writeOnly',
] as const;

function isSchema(v: unknown): v is JsonSchema {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isObjectSchema(s: JsonSchema): boolean {
  const t = s['type'];
  return t === 'object' || (Array.isArray(t) && t.includes('object')) || isSchema(s['properties']);
}

/** Convert a JSON Schema to the strict shape. Throws for an open map, which strict mode cannot express. */
export function toStrictJsonSchema(schema: JsonSchema): JsonSchema {
  return convert(schema, '#');
}

function convert(input: JsonSchema, path: string): JsonSchema {
  const out: JsonSchema = {};
  const notes: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if ((CONSTRAINT_KEYWORDS as readonly string[]).includes(key)) {
      notes.push(`${key}: ${JSON.stringify(value)}`);
      continue;
    }
    if ((DROPPED_KEYWORDS as readonly string[]).includes(key)) continue;
    switch (key) {
      case 'properties':
      case 'additionalProperties':
      case 'required':
        break; // handled with the object below
      case 'items':
        out['items'] = isSchema(value) ? convert(value, `${path}/items`) : value;
        break;
      case 'prefixItems':
        out['prefixItems'] = Array.isArray(value)
          ? value.map((v, i) => (isSchema(v) ? convert(v, `${path}/prefixItems/${i}`) : v))
          : value;
        break;
      case 'oneOf': // providers accept anyOf; exclusivity is the Zod schema's job
      case 'anyOf':
        out['anyOf'] = Array.isArray(value)
          ? value.map((v, i) => (isSchema(v) ? convert(v, `${path}/${key}/${i}`) : v))
          : value;
        break;
      case 'allOf':
        out['allOf'] = Array.isArray(value)
          ? value.map((v, i) => (isSchema(v) ? convert(v, `${path}/allOf/${i}`) : v))
          : value;
        break;
      case '$defs':
      case 'definitions':
        out[key] = isSchema(value)
          ? Object.fromEntries(
              Object.entries(value).map(([k, v]) => [
                k,
                isSchema(v) ? convert(v, `${path}/${key}/${k}`) : v,
              ]),
            )
          : value;
        break;
      default:
        out[key] = value;
    }
  }
  if (isObjectSchema(input)) {
    const extra = input['additionalProperties'];
    if (isSchema(extra) && Object.keys(extra).length > 0)
      throw new InvariantError(
        `Strict AI output cannot express an open map at ${path}: give the object fixed properties`,
        { path },
      );
    const properties = isSchema(input['properties']) ? input['properties'] : {};
    const required = new Set(
      Array.isArray(input['required'])
        ? input['required'].filter((r): r is string => typeof r === 'string')
        : [],
    );
    const strictProps: JsonSchema = {};
    for (const [name, prop] of Object.entries(properties)) {
      if (!isSchema(prop)) continue;
      const converted = convert(prop, `${path}/properties/${name}`);
      strictProps[name] = required.has(name) ? converted : withNull(converted);
    }
    out['type'] = 'object';
    out['properties'] = strictProps;
    out['required'] = Object.keys(strictProps);
    out['additionalProperties'] = false;
  }
  if (notes.length > 0) {
    const description = typeof out['description'] === 'string' ? `${out['description']} ` : '';
    out['description'] = `${description}(${notes.join(', ')})`;
  }
  return out;
}

/** The same schema, also accepting null. */
function withNull(schema: JsonSchema): JsonSchema {
  if (acceptsNull(schema)) return schema;
  const t = schema['type'];
  if (typeof t === 'string' && !('anyOf' in schema) && !('$ref' in schema)) {
    const next: JsonSchema = { ...schema, type: [t, 'null'] };
    if (Array.isArray(schema['enum'])) next['enum'] = [...schema['enum'], null];
    return next;
  }
  if (Array.isArray(t) && !('anyOf' in schema) && !('$ref' in schema)) {
    const next: JsonSchema = { ...schema, type: [...t, 'null'] };
    if (Array.isArray(schema['enum'])) next['enum'] = [...schema['enum'], null];
    return next;
  }
  if (
    Array.isArray(schema['anyOf']) &&
    Object.keys(schema).every((k) => k === 'anyOf' || k === 'description')
  )
    return { ...schema, anyOf: [...schema['anyOf'], { type: 'null' }] };
  return { anyOf: [schema, { type: 'null' }] };
}

function acceptsNull(schema: JsonSchema): boolean {
  const t = schema['type'];
  if (t === 'null' || (Array.isArray(t) && t.includes('null'))) return true;
  if (Array.isArray(schema['anyOf']))
    return schema['anyOf'].some((s) => isSchema(s) && acceptsNull(s));
  return false;
}

/**
 * Remove `null` values of properties the ORIGINAL schema does not require, recursively, so the
 * caller's Zod schema sees an absent key where the strict schema forced the model to write null.
 * Local `$ref`s (`#/$defs/...`, `#/definitions/...`) are followed; for `anyOf` the first branch
 * whose type fits the value is used.
 */
export function dropNulls(value: unknown, original: JsonSchema): unknown {
  return walk(value, original, original, 0);
}

function walk(value: unknown, schema: JsonSchema, root: JsonSchema, depth: number): unknown {
  if (depth > 64) return value;
  const resolved = resolveRef(schema, root);
  if (!resolved) return value;
  const branches = resolved['anyOf'] ?? resolved['oneOf'];
  if (Array.isArray(branches)) {
    const branch = branches
      .filter(isSchema)
      .map((b) => resolveRef(b, root))
      .find((b): b is JsonSchema => b !== null && fits(value, b));
    return branch ? walk(value, branch, root, depth + 1) : value;
  }
  if (Array.isArray(value)) {
    const items = resolved['items'];
    return isSchema(items) ? value.map((v) => walk(v, items, root, depth + 1)) : value;
  }
  if (isSchema(value) && isSchema(resolved['properties'])) {
    const props = resolved['properties'];
    const required = new Set(Array.isArray(resolved['required']) ? resolved['required'] : []);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const prop = props[k];
      if (v === null && !required.has(k) && !(isSchema(prop) && acceptsNullDeep(prop, root)))
        continue;
      out[k] = isSchema(prop) ? walk(v, prop, root, depth + 1) : v;
    }
    return out;
  }
  return value;
}

function acceptsNullDeep(schema: JsonSchema, root: JsonSchema): boolean {
  const resolved = resolveRef(schema, root);
  return resolved !== null && acceptsNull(resolved);
}

function resolveRef(schema: JsonSchema, root: JsonSchema): JsonSchema | null {
  const ref = schema['$ref'];
  if (typeof ref !== 'string') return schema;
  const match = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref);
  if (!match) return ref === '#' ? root : null;
  const defs = root[match[1] ?? ''];
  if (!isSchema(defs)) return null;
  const target = defs[decodeURIComponent((match[2] ?? '').replace(/~1/g, '/').replace(/~0/g, '~'))];
  return isSchema(target) ? target : null;
}

function fits(value: unknown, schema: JsonSchema): boolean {
  const t = schema['type'];
  const types = Array.isArray(t) ? t : typeof t === 'string' ? [t] : [];
  if (types.length === 0) return isSchema(schema['properties']) ? isSchema(value) : true;
  return types.some((type) => {
    switch (type) {
      case 'null':
        return value === null;
      case 'object':
        return isSchema(value);
      case 'array':
        return Array.isArray(value);
      case 'string':
        return typeof value === 'string';
      case 'integer':
        return Number.isInteger(value);
      case 'number':
        return typeof value === 'number';
      case 'boolean':
        return typeof value === 'boolean';
      default:
        return false;
    }
  });
}
