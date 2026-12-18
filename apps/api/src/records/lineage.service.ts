import { Inject, Injectable } from '@nestjs/common';
import { NotFoundError, type PermissionRegistry, type TenantContext } from '@tessera/core';
import type { ConnectorRegistry, ObjectStorage } from '@tessera/connector-sdk';
import {
  EntityTypeRepository,
  PgRecordStore,
  tenantScope,
  type DatabaseHandle,
  type LineageParserRow,
  type TenantTransaction,
} from '@tessera/db';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { CONNECTOR_REGISTRY } from '../sources/connectors.module';
import { OBJECT_STORAGE } from '../storage/storage.module';
import { lineageFileContentType, lineageFileName } from './lineage-file';

export interface LineageParserView {
  id: string;
  kind: string;
  /** The parser's current version; parsers are versioned in place. */
  version: number;
  updatedAt: string;
}

export interface LineageEntryView {
  rawRecordId: string;
  externalId: string | null;
  fetchedAt: string;
  linkedAt: string;
  payload: unknown;
  /** `connectorName` is the connector's display name, or the key when this host does not load it. */
  source: { id: string; name: string; connectorType: string; connectorName: string };
  run: {
    id: string;
    trigger: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
  };
  parser: LineageParserView | null;
  /** For a raw record read from a stored file; `downloadPath` is relative to `/api/v1`. */
  file: { name: string; downloadPath: string } | null;
}

export interface RecordLineage {
  record: {
    id: string;
    entityType: string;
    data: Record<string, unknown>;
    confidence: number;
    validFrom: string | null;
    createdAt: string;
    updatedAt: string;
  };
  /** The parser that last wrote the record, and whether it changed after that write. */
  parser: (LineageParserView & { changedSinceWrite: boolean }) | null;
  /** True when the record merged more than one raw record. */
  merged: boolean;
  sources: LineageEntryView[];
}

export interface LineageFile {
  name: string;
  contentType: string;
  body: Uint8Array;
}

/** The connector key of a Spec 01 upload source, which no module registers. */
const UPLOAD_CONNECTOR = 'upload';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Record lineage (R2.24): every raw record a typed record came from, with source, run, parser and
 * payload, and the stored file behind an uploaded row. Reading it needs what reading the records
 * needs: `semantic.query` plus the entity type's read permission.
 */
@Injectable()
export class RecordLineageService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(CONNECTOR_REGISTRY) private readonly connectors: ConnectorRegistry,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  async lineage(
    ctx: TenantContext,
    entityTypeKey: string,
    recordId: string,
  ): Promise<RecordLineage> {
    this.registry.require(ctx, 'semantic.query');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { typeKey, store } = await this.readable(tx, ctx, entityTypeKey);
      const record = UUID.test(recordId) ? await store.byType(recordId) : null;
      if (!record) throw new NotFoundError('Record', recordId);
      const [entries, lastParser] = await Promise.all([
        store.records.lineageEntries(record.id),
        record.parserId ? store.records.parserById(record.parserId) : null,
      ]);
      const base = `/entity-types/${encodeURIComponent(typeKey)}/records/${record.id}/lineage`;
      return {
        record: {
          id: record.id,
          entityType: typeKey,
          data: record.data,
          confidence: record.confidence,
          validFrom: record.validFrom?.toISOString() ?? null,
          createdAt: record.createdAt.toISOString(),
          updatedAt: record.updatedAt.toISOString(),
        },
        parser: lastParser
          ? {
              ...parserView(lastParser),
              changedSinceWrite: lastParser.updatedAt.getTime() > record.updatedAt.getTime(),
            }
          : null,
        merged: entries.length > 1,
        sources: entries.map((e) => ({
          rawRecordId: e.rawRecordId,
          externalId: e.externalId,
          fetchedAt: e.fetchedAt.toISOString(),
          linkedAt: e.linkedAt.toISOString(),
          payload: e.payload,
          source: { ...e.source, connectorName: this.connectorName(e.source.connectorType) },
          run: {
            id: e.run.id,
            trigger: e.run.trigger,
            status: e.run.status,
            startedAt: e.run.startedAt.toISOString(),
            finishedAt: e.run.finishedAt?.toISOString() ?? null,
          },
          parser: e.parser ? parserView(e.parser) : null,
          file: e.storageKey
            ? {
                name: lineageFileName(e.storageKey, e.run.metadata),
                downloadPath: `${base}/raw/${e.rawRecordId}/file`,
              }
            : null,
        })),
      };
    });
  }

  /** The stored file one of the record's raw records was read from. */
  async file(
    ctx: TenantContext,
    entityTypeKey: string,
    recordId: string,
    rawRecordId: string,
  ): Promise<LineageFile> {
    this.registry.require(ctx, 'semantic.query');
    const found = await tenantScope(this.database.db, ctx, async (tx) => {
      const { store } = await this.readable(tx, ctx, entityTypeKey);
      if (!UUID.test(recordId) || !UUID.test(rawRecordId)) return null;
      const record = await store.byType(recordId);
      if (!record) return null;
      // Only a raw record of this record's lineage: the id alone grants nothing.
      const entry = (await store.records.lineageEntries(record.id)).find(
        (e) => e.rawRecordId === rawRecordId,
      );
      return entry?.storageKey
        ? { key: entry.storageKey, name: lineageFileName(entry.storageKey, entry.run.metadata) }
        : null;
    });
    if (!found) throw new NotFoundError('File of raw record', rawRecordId);
    const body = await this.storage.get(found.key);
    return { name: found.name, contentType: lineageFileContentType(found.name), body };
  }

  private connectorName(key: string): string {
    if (this.connectors.has(key)) return this.connectors.get(key).name;
    return key === UPLOAD_CONNECTOR ? 'File upload' : key;
  }

  /** The entity type, checked for its read permission, and a record reader bound to it. */
  private async readable(tx: TenantTransaction, ctx: TenantContext, entityTypeKey: string) {
    const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
    if (!type) throw new NotFoundError('Entity type', entityTypeKey);
    if (type.definition.readPermission) this.registry.require(ctx, type.definition.readPermission);
    const records = new PgRecordStore(tx, ctx.tenantId);
    return {
      typeKey: type.key,
      store: { records, byType: (id: string) => records.byId(type.id, id) },
    };
  }
}

function parserView(p: LineageParserRow): LineageParserView {
  return { id: p.id, kind: p.kind, version: p.version, updatedAt: p.updatedAt.toISOString() };
}
