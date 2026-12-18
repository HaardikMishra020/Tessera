import type { AiGateway, AiProviderName, TenantContext } from '@tessera/core';
import {
  aiExtractionOutputSchema,
  type AiExtractedRecord,
  type AiExtractionOutput,
  type AiParser as AiParserDefinition,
  type EntityType,
} from '@tessera/schemas';
import { DEFAULT_LOCALE, type NormaliseLocale } from './normalise';
import {
  prepareCandidate,
  writeCandidates,
  type CandidateError,
  type CandidateRecord,
  type RecordStore,
  type RejectedCandidate,
} from './pipeline';

/**
 * The AI extraction parser (Spec 03, R3.13 to R3.18): the parts the worker's parse step and the
 * API's preview share. A raw record that carries a document (a PDF in object storage) is sent to
 * the AI gateway with the administrator's instruction; the model answers with candidate records
 * shaped by the target entity type, each with a confidence and evidence. Candidates at or above
 * the parser's threshold go through the shared write pipeline; the others are held for review.
 */

/**
 * Fixed guidance sent before the administrator's instruction. It names no entity type or field:
 * those reach the model through the output schema, so the recorded fake fixtures are keyed on the
 * instruction and the document only (changing this text changes every fixture key).
 */
export const AI_EXTRACTION_PREAMBLE = [
  'Extract every record the attached document holds, as entries of "records" in document order.',
  'Give each field value exactly as the document states it, and leave out any value the document does not state.',
  'For each record give a confidence between 0 and 1 for how certain you are that every value was read correctly;',
  'lower it for values that are hard to read, partly covered or inferred.',
  'For each value give evidence: the 1-based page number and the exact text it was read from.',
  'The administrator of this data source describes the document as follows.',
].join(' ');

/** The instruction the gateway receives for an AI parser definition. */
export function extractionInstruction(definition: Pick<AiParserDefinition, 'instruction'>): string {
  return `${AI_EXTRACTION_PREAMBLE}\n\n${definition.instruction.trim()}`;
}

/** The reason recorded when the provider could not see some pages of the document (R3.8b). */
export const UNREADABLE_PAGES_REASON = 'this AI provider cannot read scanned pages';

/** The document a raw record points at: files received through a connector's `files` capability. */
export interface DocumentRef {
  storageKey: string;
  fileName: string | null;
  contentType: string | null;
}

/**
 * The document of a raw record, if it has one: the raw record's own storage key, or a payload
 * with `storageKey` (and optionally `fileName`, `contentType`) as file uploads write it (T3.2).
 */
export function documentOf(raw: { payload: unknown; storageKey?: string | null }): DocumentRef {
  const payload =
    raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
      ? (raw.payload as Record<string, unknown>)
      : {};
  const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
  const storageKey = str(payload['storageKey']) ?? str(raw.storageKey);
  if (!storageKey)
    throw new AiParseError('This raw record has no document for an AI parser to read.');
  const contentType = str(payload['contentType']);
  if (contentType !== null && contentType !== 'application/pdf')
    throw new AiParseError(`An AI parser reads PDF documents; this one is ${contentType}.`);
  return { storageKey, fileName: str(payload['fileName']), contentType };
}

/** A failure of the AI parser that is not the gateway's own (no document, unsupported type). */
export class AiParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiParseError';
  }
}

/**
 * One model extraction of one raw record, kept so a replay with the same parser version reuses it
 * instead of calling the model again (R3.18). Stored in the run's metadata under `aiExtractions`.
 */
export interface StoredAiExtraction {
  parserId: string;
  parserVersion: number;
  provider: AiProviderName;
  model: string;
  extractedAt: string;
  /** 1-based pages the model never saw (a provider without native PDF input, R3.8b). */
  unreadablePages: number[];
  output: AiExtractionOutput;
}

export interface ExtractInput {
  entityType: EntityType;
  definition: AiParserDefinition;
  parserId: string;
  parserVersion: number;
  bytes: Uint8Array;
  runId?: string;
}

/** Call the gateway once for one document. Throws the gateway's typed errors unchanged. */
export async function extractDocument(
  gateway: AiGateway,
  ctx: TenantContext,
  input: ExtractInput,
): Promise<StoredAiExtraction> {
  const result = await gateway.run(ctx, {
    purpose: 'extract_records',
    instruction: extractionInstruction(input.definition),
    document: { kind: 'pdf', bytes: input.bytes },
    output: aiExtractionOutputSchema(input.entityType, input.definition.fieldHints),
    outputName: 'extracted_records',
    ...(input.runId ? { runId: input.runId } : {}),
  });
  return {
    parserId: input.parserId,
    parserVersion: input.parserVersion,
    provider: result.provider,
    model: result.model,
    extractedAt: new Date().toISOString(),
    unreadablePages: result.pdfText?.unreadablePages ?? [],
    output: result.output,
  };
}

/** Evidence for one field value: where in the document the model read it. */
export interface Evidence {
  field: string;
  page: number;
  text: string;
}

/** A candidate the model produced, with its place in the extraction. */
export interface AiCandidate extends CandidateRecord {
  rawRecordId: string;
  /** Position in the extraction's `records`, stable across replays of the same extraction. */
  index: number;
  evidence: Evidence[];
}

export type HoldReason = 'below_threshold' | 'unreadable_pages' | 'invalid';

/**
 * A candidate that did not reach the record store and waits for review (R3.16, R3.8b). The
 * worker queues each one as a review item (`review_items`, T3.4).
 */
export interface HeldCandidate {
  rawRecordId: string;
  index: number;
  entityTypeId: string;
  parserId: string;
  parserVersion: number;
  /** Field values as the model gave them, before normalisation. */
  values: Record<string, unknown>;
  confidence: number;
  evidence: Evidence[];
  /** The first page the evidence cites, for the side-by-side review; null without evidence. */
  page: number | null;
  reason: HoldReason;
  /** One readable sentence: why the candidate is held. */
  reasonText: string;
  /** Validation and reference errors (reason `invalid`), else empty. */
  errors: CandidateError[];
}

export interface ClassifyOptions {
  rawRecordId: string;
  entityTypeId: string;
  parserId: string;
  parserVersion: number;
  confidenceThreshold: number;
}

function candidateOf(record: AiExtractedRecord, index: number, o: ClassifyOptions): AiCandidate {
  return {
    entityTypeId: o.entityTypeId,
    data: { ...record.fields },
    confidence: record.confidence,
    rawRecordId: o.rawRecordId,
    index,
    evidence: record.evidence.map((e) => ({ field: e.field, page: e.page, text: e.text })),
  };
}

function hold(
  c: AiCandidate,
  o: ClassifyOptions,
  reason: HoldReason,
  reasonText: string,
  errors: CandidateError[] = [],
): HeldCandidate {
  const pages = c.evidence.map((e) => e.page);
  return {
    rawRecordId: c.rawRecordId,
    index: c.index,
    entityTypeId: c.entityTypeId,
    parserId: o.parserId,
    parserVersion: o.parserVersion,
    values: c.data,
    confidence: c.confidence,
    evidence: c.evidence,
    page: pages.length > 0 ? Math.min(...pages) : null,
    reason,
    reasonText,
    errors,
  };
}

/**
 * Split one extraction into candidates to write and candidates to hold. When the model could not
 * see some pages (R3.8b) the document is incomplete, so every candidate it yielded is held with
 * that reason; otherwise a candidate below the threshold is held (R3.16).
 */
export function classifyExtraction(
  extraction: StoredAiExtraction,
  o: ClassifyOptions,
): { accepted: AiCandidate[]; held: HeldCandidate[] } {
  const accepted: AiCandidate[] = [];
  const held: HeldCandidate[] = [];
  const unreadable = extraction.unreadablePages;
  extraction.output.records.forEach((record, index) => {
    const c = candidateOf(record, index, o);
    if (unreadable.length > 0) {
      held.push(
        hold(
          c,
          o,
          'unreadable_pages',
          `Pages ${unreadable.join(', ')} were not read: ${UNREADABLE_PAGES_REASON}.`,
        ),
      );
    } else if (!(c.confidence >= o.confidenceThreshold)) {
      held.push(
        hold(
          c,
          o,
          'below_threshold',
          `Confidence ${c.confidence} is below the parser's threshold of ${o.confidenceThreshold}.`,
        ),
      );
    } else {
      accepted.push(c);
    }
  });
  return { accepted, held };
}

/** A record store whose rejections are captured instead of written to `rejected_records`. */
function holdingStore(store: RecordStore): RecordStore {
  return {
    entityTypeById: (id) => store.entityTypeById(id),
    entityTypeByKey: (key) => store.entityTypeByKey(key),
    recordIdByNaturalKey: (id, hash) => store.recordIdByNaturalKey(id, hash),
    upsert: (prepared, parserId) => store.upsert(prepared, parserId),
    reject: async () => undefined,
  };
}

export interface AiWriteInput {
  /** Each raw record with its extraction, in arrival order. */
  extractions: ReadonlyArray<{ rawRecordId: string; extraction: StoredAiExtraction }>;
  entityTypeId: string;
  parserId: string;
  parserVersion: number;
  confidenceThreshold: number;
  runId?: string | null;
  /** Validate and normalise only, as the preview does (R3.17). */
  dryRun?: boolean;
  locale?: NormaliseLocale;
}

export interface AiWriteReport {
  created: number;
  merged: number;
  /** Candidates held for review: below the threshold, unreadable pages, or failing validation. */
  queued: number;
  /** Candidates that passed validation (written, or would be written in a dry run). */
  accepted: AiCandidate[];
  held: HeldCandidate[];
}

/**
 * Classify every extraction and send the accepted candidates through the shared pipeline
 * (validate, normalise, resolve references, deduplicate; R3.15) with their confidence and lineage.
 * A candidate the pipeline rejects is held for review with its errors (R3.16) rather than written
 * to `rejected_records`.
 */
export async function writeAiCandidates(
  input: AiWriteInput,
  store: RecordStore,
): Promise<AiWriteReport> {
  const options = {
    entityTypeId: input.entityTypeId,
    parserId: input.parserId,
    parserVersion: input.parserVersion,
    confidenceThreshold: input.confidenceThreshold,
  };
  const toWrite: AiCandidate[] = [];
  const held: HeldCandidate[] = [];
  for (const { rawRecordId, extraction } of input.extractions) {
    const split = classifyExtraction(extraction, { ...options, rawRecordId });
    toWrite.push(...split.accepted);
    held.push(...split.held);
  }
  const report = await writeCandidates(toWrite, holdingStore(store), {
    locale: input.locale ?? DEFAULT_LOCALE,
    parserId: input.parserId,
    runId: input.runId ?? null,
    dryRun: input.dryRun ?? false,
  });
  const rejected = new Map<CandidateRecord, RejectedCandidate>(
    report.rejections.map((r) => [r.candidate, r]),
  );
  const accepted: AiCandidate[] = [];
  for (const c of toWrite) {
    const r = rejected.get(c);
    if (!r) {
      accepted.push(c);
      continue;
    }
    const first = r.errors[0];
    held.push(
      hold(
        c,
        { ...options, rawRecordId: c.rawRecordId },
        'invalid',
        first
          ? `The values do not pass validation: ${first.field ? `${first.field}: ` : ''}${first.message}.`
          : 'The values do not pass validation.',
        r.errors,
      ),
    );
  }
  const order = new Map(input.extractions.map((e, i) => [e.rawRecordId, i]));
  held.sort(
    (a, b) =>
      (order.get(a.rawRecordId) ?? 0) - (order.get(b.rawRecordId) ?? 0) || a.index - b.index,
  );
  return {
    created: report.created,
    merged: report.merged,
    queued: held.length,
    accepted,
    held,
  };
}

/** A held candidate a reviewer approved, with the values to write (Spec 03, R3.21). */
export interface ReviewedCandidate {
  entityTypeId: string;
  rawRecordId: string;
  parserId: string | null;
  /** Field values in the shape the model gives them (or a reviewer's correction of them). */
  values: Record<string, unknown>;
  confidence: number;
}

export type ReviewedWriteResult =
  | {
      ok: true;
      recordId: string;
      /** False when the values merged into an existing record with the same natural key. */
      created: boolean;
      /** The normalised values that were written. */
      data: Record<string, unknown>;
    }
  | { ok: false; errors: CandidateError[] };

/**
 * Write one approved candidate through the shared pipeline (validate, normalise, resolve
 * references, deduplicate by natural key) with its confidence and lineage to the raw record. A
 * candidate that fails is not written anywhere (not to `rejected_records` either): the review item
 * stays pending with the errors (R3.21).
 */
export async function writeReviewedCandidate(
  candidate: ReviewedCandidate,
  store: RecordStore,
  locale: NormaliseLocale = DEFAULT_LOCALE,
): Promise<ReviewedWriteResult> {
  const result = await prepareCandidate(
    {
      entityTypeId: candidate.entityTypeId,
      data: candidate.values,
      confidence: candidate.confidence,
      rawRecordId: candidate.rawRecordId,
    },
    store,
    locale,
  );
  if (!result.ok) return { ok: false, errors: result.rejection.errors };
  const { prepared } = result;
  const counts = await store.upsert([prepared], candidate.parserId);
  const recordId = await store.recordIdByNaturalKey(prepared.entityTypeId, prepared.naturalKeyHash);
  if (!recordId) throw new Error('the approved record was not found after its write');
  return { ok: true, recordId, created: counts.created > 0, data: prepared.data };
}
