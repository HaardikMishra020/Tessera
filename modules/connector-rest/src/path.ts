/**
 * Dot paths into JSON documents: `data.items`, `meta.next_cursor`, `results[0].id`. An empty
 * path or `$` names the document itself; a leading `$.` is tolerated so JSONPath-style paths
 * copied from API documentation work unchanged.
 */
export function pathSegments(path: string): string[] {
  const trimmed = path.trim().replace(/^\$\.?/, '');
  if (trimmed === '') return [];
  return trimmed
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((s) => s !== '');
}

export function isRootPath(path: string): boolean {
  return pathSegments(path).length === 0;
}

/** The value at `path`, or undefined when any segment is missing. Arrays accept numeric segments. */
export function valueAtPath(document: unknown, path: string): unknown {
  let current: unknown = document;
  for (const segment of pathSegments(path)) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      current = Number.isInteger(index) ? current[index] : undefined;
    } else if (current !== null && typeof current === 'object') {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
    if (current === undefined) return undefined;
  }
  return current;
}

/** Strings and finite numbers are the only values that travel as query parameters or ids. */
export type ScalarValue = string | number;

export function asScalar(value: unknown): ScalarValue | null {
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

/** Numbers compare numerically, everything else as strings; ISO timestamps sort correctly as strings. */
export function maxScalar(a: ScalarValue | null, b: ScalarValue | null): ScalarValue | null {
  if (a === null) return b;
  if (b === null) return a;
  if (typeof a === 'number' && typeof b === 'number') return Math.max(a, b);
  return String(b) > String(a) ? b : a;
}
