import { createEvent, type AiGateway, type TenantContext } from '@tessera/core';
import {
  IngestionRepository,
  PgOutboxAppender,
  PgRecordStore,
  ReviewItemRepository,
  type ParserRow,
  type RawRecordRow,
  type TenantTransaction,
} from '@tessera/db';
import {
  documentOf,
  extractDocument,
  writeAiCandidates,
  type HeldCandidate,
  type StoredAiExtraction,
} from '@tessera/parser-sdk';
import { aiParserSchema, type AiParser, type EntityType } from '@tessera/schemas';

/** Where the documents behind raw records are read from (object storage). */
export interface DocumentReader {
  get(key: string): Promise<Uint8Array>;
}

/** What an AI parser needs beyond the database: the gateway and the stored documents. */
export interface AiParseDeps {
  gateway: AiGateway;
  documents: DocumentReader;
}

/** An extraction ready to classify, and whether it came from an earlier run (R3.18). */
export interface PreparedExtraction {
  extraction: StoredAiExtraction;
  reused: boolean;
}

export interface AiParserContext {
  definition: AiParser;
  entityType: EntityType;
}

/** The validated definition and target entity type of an AI parser row. */
export async function aiParserContext(
  tx: TenantTransaction,
  ctx: TenantContext,
  parserRow: ParserRow,
): Promise<AiParserContext> {
  const definition = aiParserSchema.parse(parserRow.definition);
  const entityType = await new PgRecordStore(tx, ctx.tenantId).entityTypeById(
    parserRow.entityTypeId,
  );
  if (!entityType) throw new Error(`AI parser ${parserRow.id} targets a missing entity type`);
  return { definition, entityType };
}

function isStoredExtraction(v: unknown, parserRow: ParserRow): v is StoredAiExtraction {
  if (!v || typeof v !== 'object') return false;
  const e = v as Partial<StoredAiExtraction>;
  return (
    e.parserId === parserRow.id &&
    e.parserVersion === parserRow.version &&
    !!e.output &&
    Array.isArray(e.output.records) &&
    Array.isArray(e.unreadablePages)
  );
}

/** Earlier extractions of these raw records by this exact parser version (R3.18). */
export async function storedExtractions(
  tx: TenantTransaction,
  ctx: TenantContext,
  sourceId: string,
  parserRow: ParserRow,
  raws: readonly RawRecordRow[],
): Promise<Map<string, StoredAiExtraction>> {
  const found = await new IngestionRepository(tx, ctx.tenantId).storedAiExtractions(
    sourceId,
    raws.map((r) => r.id),
    parserRow.id,
    parserRow.version,
  );
  const out = new Map<string, StoredAiExtraction>();
  for (const [rawId, value] of found)
    if (isStoredExtraction(value, parserRow)) out.set(rawId, value);
  return out;
}

/**
 * One extraction per raw record: reused when this parser version already extracted it, otherwise
 * read from object storage and sent to the gateway. A gateway failure (refusal, invalid output,
 * limit, provider error) stops the job with a message naming the document; nothing is written.
 */
export async function prepareExtractions(
  ctx: TenantContext,
  deps: AiParseDeps,
  parserRow: ParserRow,
  parser: AiParserContext,
  raws: readonly RawRecordRow[],
  stored: ReadonlyMap<string, StoredAiExtraction>,
  runId: string,
): Promise<Map<string, PreparedExtraction>> {
  const prepared = new Map<string, PreparedExtraction>();
  for (const raw of raws) {
    const earlier = stored.get(raw.id);
    if (earlier) {
      prepared.set(raw.id, { extraction: earlier, reused: true });
      continue;
    }
    const doc = documentOf(raw);
    const name = doc.fileName ?? raw.externalId ?? raw.id;
    try {
      const bytes = await deps.documents.get(doc.storageKey);
      const extraction = await extractDocument(deps.gateway, ctx, {
        entityType: parser.entityType,
        definition: parser.definition,
        parserId: parserRow.id,
        parserVersion: parserRow.version,
        bytes,
        runId,
      });
      prepared.set(raw.id, { extraction, reused: false });
    } catch (e) {
      throw new Error(`${name}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }
  return prepared;
}

export interface AiParseResult {
  created: number;
  merged: number;
  rejected: number;
  queued: number;
  held: HeldCandidate[];
  /** Review items created by this parse; a replay that holds the same candidates creates none. */
  reviewItemsCreated: number;
  writtenEntityTypeIds: string[];
  /** Merged into the run's metadata: extractions made now, the held count and a summary. */
  metadata: Record<string, unknown>;
}

/**
 * The AI parser's parse step inside the caller's tenant transaction (R3.14 to R3.18): resolve an
 * extraction per raw record (from `prepared`, from an earlier run with the same parser version, or
 * from the gateway), write the accepted candidates through the shared pipeline with confidence and
 * lineage, queue the rest as review items (T3.4, R3.19), and announce `records.written` like a
 * mapping parse and `review.item_queued` per new item, all in the caller's transaction.
 */
export async function parseWithAi(
  tx: TenantTransaction,
  ctx: TenantContext,
  input: {
    runId: string;
    sourceId: string;
    parserRow: ParserRow;
    raws: readonly RawRecordRow[];
    prepared?: ReadonlyMap<string, PreparedExtraction>;
  },
  deps: AiParseDeps | undefined,
): Promise<AiParseResult> {
  const { parserRow, raws } = input;
  const parser = await aiParserContext(tx, ctx, parserRow);
  const ready = new Map<string, PreparedExtraction>();
  for (const raw of raws) {
    const p = input.prepared?.get(raw.id);
    if (p && isStoredExtraction(p.extraction, parserRow)) ready.set(raw.id, p);
  }
  const missing = raws.filter((r) => !ready.has(r.id));
  if (missing.length > 0) {
    const stored = await storedExtractions(tx, ctx, input.sourceId, parserRow, missing);
    const needsModel = missing.some((r) => !stored.has(r.id));
    if (needsModel && !deps)
      throw new Error('This source has an AI parser, but the worker has no AI gateway configured');
    const more = deps
      ? await prepareExtractions(ctx, deps, parserRow, parser, missing, stored, input.runId)
      : new Map([...stored].map(([id, extraction]) => [id, { extraction, reused: true }]));
    for (const [id, p] of more) ready.set(id, p);
  }

  const extractions = raws.flatMap((raw) => {
    const p = ready.get(raw.id);
    return p ? [{ rawRecordId: raw.id, extraction: p.extraction }] : [];
  });
  const report = await writeAiCandidates(
    {
      extractions,
      entityTypeId: parserRow.entityTypeId,
      parserId: parserRow.id,
      parserVersion: parserRow.version,
      confidenceThreshold: parser.definition.confidenceThreshold,
      runId: input.runId,
    },
    new PgRecordStore(tx, ctx.tenantId),
  );

  const writtenEntityTypeIds = report.created + report.merged > 0 ? [parserRow.entityTypeId] : [];
  const outbox = new PgOutboxAppender(tx);
  for (const entityTypeId of writtenEntityTypeIds)
    await outbox.append(
      createEvent(ctx, 'records.written', {
        entityTypeId,
        created: report.created,
        merged: report.merged,
        runId: input.runId,
      }),
    );

  // Held candidates become review items in the same transaction as the written records. A replay
  // with the same parser version holds the same candidates; the unique key skips those.
  const queuedItems = await new ReviewItemRepository(tx, ctx.tenantId).queue(
    report.held.map((held) => ({ sourceId: input.sourceId, runId: input.runId, held })),
  );
  for (const item of queuedItems)
    await outbox.append(
      createEvent(ctx, 'review.item_queued', {
        reviewItemId: item.id,
        sourceId: item.sourceId,
        entityTypeId: item.entityTypeId,
        rawRecordId: item.rawRecordId,
        reason: item.reason,
        runId: input.runId,
      }),
    );

  const fresh = [...ready].filter(([, p]) => !p.reused);
  const reused = ready.size - fresh.length;
  const last = fresh.at(-1)?.[1].extraction;
  return {
    created: report.created,
    merged: report.merged,
    rejected: 0,
    queued: report.queued,
    held: report.held,
    reviewItemsCreated: queuedItems.length,
    writtenEntityTypeIds,
    metadata: {
      queued: report.queued,
      reviewItemsCreated: queuedItems.length,
      aiExtractions: Object.fromEntries(fresh.map(([id, p]) => [id, p.extraction])),
      ai: {
        provider: last?.provider ?? deps?.gateway.provider ?? null,
        model: last?.model ?? deps?.gateway.model ?? null,
        calls: fresh.length,
        reused,
        candidates: report.accepted.length + report.queued,
        unreadableDocuments: [...ready]
          .filter(([, p]) => p.extraction.unreadablePages.length > 0)
          .map(([id]) => id),
      },
    },
  };
}
