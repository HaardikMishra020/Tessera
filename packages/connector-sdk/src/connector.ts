import type { z } from 'zod';
import type { FetchedRecord } from './raw';

/** One page of a fetch: records, the checkpoint to resume from, and whether the source is drained. */
export interface FetchPage {
  records: FetchedRecord[];
  /** Opaque, JSON-serialisable; stored on the data source when the run succeeds. */
  checkpoint: unknown | null;
  done: boolean;
}

export interface ConnectorTestResult {
  ok: boolean;
  /** One sentence for the admin screen: what works, or the first problem found. Never a secret. */
  message: string;
}

/** One file handed to a connector that accepts files (Spec 03, R3.9). */
export interface IncomingFile {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

/**
 * What a connector makes of one incoming file: a summary that becomes part of the raw record's
 * payload, or a one-sentence reason the file is refused (R3.11). Never throws for a bad file.
 */
export type FileInspection =
  | { ok: true; contentType: string; summary: Record<string, unknown> }
  | { ok: false; reason: string };

/**
 * The optional file capability of a connector: sources of a connector that declares it accept
 * files through `POST /sources/:id/files`. The host stores each accepted file in object storage
 * and records one raw record per distinct file content.
 */
export interface ConnectorFileIntake {
  /** Accepted file name extensions, lower case with the dot, for example `.pdf`. */
  extensions: readonly string[];
  /** Largest accepted file in bytes. */
  maxBytes: number;
  inspect(file: IncomingFile): Promise<FileInspection>;
}

export interface ConnectorStream {
  key: string;
  name: string;
  description?: string;
}

/**
 * The contract every connector module implements (Spec 02, R2.1). A connector knows how to reach
 * a kind of source and yield raw records; it knows nothing about entity types, parsers or tenants.
 * `key` is the connector type stored on a data source.
 */
export interface ConnectorDefinition<TConfig = unknown> {
  key: string;
  name: string;
  description: string;
  /** Validates and types a data source's configuration; also rendered as a form by the admin console. */
  configSchema: z.ZodType<TConfig>;
  /** Dotted paths inside the configuration that are encrypted at rest and masked on read. */
  secretFields: readonly string[];
  test(config: TConfig): Promise<ConnectorTestResult>;
  discoverStreams?(config: TConfig): Promise<ConnectorStream[]>;
  describeSchema?(config: TConfig, stream: string): Promise<{ columns: string[] }>;
  fetch(config: TConfig, stream: string, checkpoint: unknown | null): AsyncIterable<FetchPage>;
  /** Present when sources of this connector receive files by upload (Spec 03, R3.9). */
  files?: ConnectorFileIntake;
}

/**
 * Narrow a module manifest contribution (the core knows it only as `{ key }`) to a connector
 * definition. Both hosts use this when registering `manifest.connectors` (ADR 0009).
 */
export function isConnectorDefinition(contribution: {
  key: string;
}): contribution is ConnectorDefinition {
  const c = contribution as Partial<ConnectorDefinition>;
  return (
    typeof c.key === 'string' &&
    typeof c.name === 'string' &&
    typeof c.fetch === 'function' &&
    typeof c.test === 'function' &&
    c.configSchema !== undefined &&
    Array.isArray(c.secretFields)
  );
}

/** The default stream key for connectors that expose exactly one stream. */
export const DEFAULT_STREAM = 'default';

export type ConnectorRegistryErrorCode =
  'unknown_connector' | 'duplicate_connector' | 'invalid_connector_key';

export class ConnectorRegistryError extends Error {
  constructor(
    readonly code: ConnectorRegistryErrorCode,
    readonly key: string,
    message: string,
  ) {
    super(message);
    this.name = 'ConnectorRegistryError';
  }
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Connector definitions known to one host process (R2.2). Filled by the module loader at startup. */
export class ConnectorRegistry {
  private readonly definitions = new Map<string, ConnectorDefinition>();

  register<TConfig>(definition: ConnectorDefinition<TConfig>): void {
    if (!KEY_PATTERN.test(definition.key)) {
      throw new ConnectorRegistryError(
        'invalid_connector_key',
        definition.key,
        `Connector key "${definition.key}" must be lower snake case`,
      );
    }
    if (this.definitions.has(definition.key)) {
      throw new ConnectorRegistryError(
        'duplicate_connector',
        definition.key,
        `Connector "${definition.key}" is already registered`,
      );
    }
    // The registry is heterogeneous; the config type is recovered through configSchema at use.
    this.definitions.set(definition.key, definition as ConnectorDefinition);
  }

  registerAll(definitions: readonly ConnectorDefinition[]): void {
    for (const d of definitions) this.register(d);
  }

  has(key: string): boolean {
    return this.definitions.has(key);
  }

  get(key: string): ConnectorDefinition {
    const definition = this.definitions.get(key);
    if (!definition) {
      throw new ConnectorRegistryError(
        'unknown_connector',
        key,
        `No connector is registered under "${key}"`,
      );
    }
    return definition;
  }

  /** Sorted by key, for stable listings. */
  list(): ConnectorDefinition[] {
    return [...this.definitions.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
}

export function createConnectorRegistry(): ConnectorRegistry {
  return new ConnectorRegistry();
}
