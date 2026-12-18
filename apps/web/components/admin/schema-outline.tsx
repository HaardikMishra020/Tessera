import type { JsonSchema } from '@tessera/schemas';
import styles from './admin.module.css';

const MAX_DEPTH = 4;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function typeLabel(schema: Record<string, unknown>): string {
  if (Array.isArray(schema['enum'])) return (schema['enum'] as unknown[]).map(String).join(' | ');
  if (schema['const'] !== undefined) return `"${String(schema['const'])}"`;
  const anyOf = (schema['anyOf'] ?? schema['oneOf']) as unknown[] | undefined;
  if (Array.isArray(anyOf))
    return anyOf
      .map((s) => {
        const r = asRecord(s);
        return r ? typeLabel(r) : 'any';
      })
      .join(' | ');
  const type = schema['type'];
  if (type === 'array') {
    const items = asRecord(schema['items']);
    return `array of ${items ? typeLabel(items) : 'any'}`;
  }
  if (typeof type === 'string') return type;
  if (Array.isArray(type)) return type.map(String).join(' | ');
  return schema['properties'] ? 'object' : 'any';
}

function Properties({ schema, depth }: { schema: Record<string, unknown>; depth: number }) {
  const properties = asRecord(schema['properties']);
  const required = new Set(
    Array.isArray(schema['required']) ? (schema['required'] as unknown[]).map(String) : [],
  );
  if (!properties || depth > MAX_DEPTH) return null;
  return (
    <ul>
      {Object.entries(properties).map(([name, raw]) => {
        const prop = asRecord(raw) ?? {};
        const nested = asRecord(prop['items']) ?? prop;
        return (
          <li key={name}>
            <code>{name}</code>
            {required.has(name) ? ' (required)' : ''}: {typeLabel(prop)}
            {typeof prop['description'] === 'string' ? ` — ${prop['description']}` : ''}
            <Properties schema={nested} depth={depth + 1} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A readable outline of a JSON Schema generated from the Zod schemas (R1.37): property names,
 * types, required flags and descriptions. Unions list each branch. Good enough to fill the JSON
 * form beside it; the polished builders are Spec 04.
 */
export function SchemaOutline({ schema, title }: { schema: JsonSchema; title: string }) {
  const branches = (schema['anyOf'] ?? schema['oneOf']) as unknown[] | undefined;
  return (
    <details className={styles.schema}>
      <summary>{title}</summary>
      {Array.isArray(branches) ? (
        <ol>
          {branches.map((b, i) => {
            const branch = asRecord(b) ?? {};
            return (
              <li key={i}>
                {typeLabel(branch)}
                <Properties schema={branch} depth={1} />
              </li>
            );
          })}
        </ol>
      ) : (
        <Properties schema={schema} depth={1} />
      )}
    </details>
  );
}
