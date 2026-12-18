import { createHash } from 'node:crypto';

/** What a connector hands to the platform for one source item, before any parser runs. */
export interface FetchedRecord {
  externalId: string | null;
  payload: unknown;
  contentHash: string;
}

/** Canonical JSON (sorted keys) so the same content always hashes the same way. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function contentHash(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export function fetchedRecord(payload: unknown, externalId: string | null = null): FetchedRecord {
  return { externalId, payload, contentHash: contentHash(payload) };
}

/**
 * Connector contract (docs/ARCHITECTURE.md, "Connector interface"). The upload connector is
 * implemented inside the API; scheduled connectors arrive with Spec 02.
 */
export interface Connector<TConfig = unknown> {
  readonly type: string;
  validateConfig(config: unknown): TConfig;
  test(config: TConfig): Promise<{ ok: boolean; message?: string }>;
  fetch(config: TConfig, checkpoint: unknown | null): AsyncIterable<FetchedRecord>;
}
