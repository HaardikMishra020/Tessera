import { CURSOR_ALIAS } from './sql';

/**
 * Make a driver value JSON-safe so a raw record can be stored and hashed: dates become ISO
 * strings, bigints strings, byte arrays base64, non-finite numbers their textual form. Arrays
 * and plain objects (json columns, composites) are converted recursively.
 */
export function toJsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = toJsonSafe(entry);
    }
    return out;
  }
  return value;
}

/** The record payload for one row: every source column, without the connector's cursor alias. */
export function rowToPayload(row: Record<string, unknown>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === CURSOR_ALIAS) continue;
    payload[key] = toJsonSafe(value);
  }
  return payload;
}

/** The external id of a row: the id column as text, or null when the column is absent or null. */
export function rowExternalId(
  row: Record<string, unknown>,
  idColumn: string | undefined,
): string | null {
  if (!idColumn) return null;
  const value = row[idColumn];
  if (value === null || value === undefined) return null;
  const safe = toJsonSafe(value);
  return typeof safe === 'string' ? safe : JSON.stringify(safe);
}
