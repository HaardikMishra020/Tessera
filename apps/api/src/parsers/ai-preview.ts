import { ValidationError } from '@tessera/core';
import type { EntityTypeRow } from '@tessera/db';
import type { Evidence, HeldCandidate, HoldReason } from '@tessera/parser-sdk';
import {
  aiParserSchema,
  extractableFields,
  type AiParser as AiParserDefinition,
} from '@tessera/schemas';

/** One candidate of an AI preview (R3.17): what the parser would write or hold, and why. */
export interface AiPreviewCandidate {
  index: number;
  values: Record<string, unknown>;
  confidence: number;
  evidence: Evidence[];
  page: number | null;
  /** `write`: passes the threshold and validation; `review`: would wait in the review queue. */
  status: 'write' | 'review';
  reason: HoldReason | null;
  reasonText: string | null;
  errors: { field: string | null; message: string }[];
}

/** `POST /sources/:id/parser/preview` for an AI parser: one document, nothing written. */
export interface AiPreview {
  kind: 'ai';
  rawRecordId: string;
  fileName: string | null;
  provider: string;
  model: string;
  /** Pages the provider could not read (R3.8b); every candidate is then held. */
  unreadablePages: number[];
  candidates: AiPreviewCandidate[];
  summary: { candidates: number; wouldWrite: number; wouldQueue: number };
}

export function previewCandidates(
  accepted: ReadonlyArray<{
    index: number;
    data: Record<string, unknown>;
    confidence: number;
    evidence: Evidence[];
  }>,
  held: readonly HeldCandidate[],
): AiPreviewCandidate[] {
  const out: AiPreviewCandidate[] = [
    ...accepted.map((c) => ({
      index: c.index,
      values: c.data,
      confidence: c.confidence,
      evidence: c.evidence,
      page: c.evidence.length > 0 ? Math.min(...c.evidence.map((e) => e.page)) : null,
      status: 'write' as const,
      reason: null,
      reasonText: null,
      errors: [],
    })),
    ...held.map((h) => ({
      index: h.index,
      values: h.values,
      confidence: h.confidence,
      evidence: h.evidence,
      page: h.page,
      status: 'review' as const,
      reason: h.reason,
      reasonText: h.reasonText,
      errors: h.errors,
    })),
  ];
  return out.sort((a, b) => a.index - b.index);
}

/** Whether a parser save or preview body is an AI parser definition. */
export function isAiBody(body: unknown): boolean {
  return (body as { kind?: unknown } | null)?.kind === 'ai';
}

/**
 * Validate an AI parser definition against the entity type it targets (R3.13): the Zod schema
 * first, then that it names this entity type, hints only its fields, and that the entity type has
 * a field a model can fill.
 */
export function validateAiDefinition(type: EntityTypeRow, body: unknown): AiParserDefinition {
  const parsed = aiParserSchema.safeParse(body);
  if (!parsed.success)
    throw new ValidationError(
      'Invalid AI parser',
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  const issues: { path: string; message: string }[] = [];
  if (parsed.data.entityType !== type.key)
    issues.push({ path: 'entityType', message: `must be ${type.key}` });
  const fields = new Set(extractableFields(type.definition).map((f) => f.key));
  if (fields.size === 0)
    issues.push({ path: 'entityType', message: `${type.key} has no field a model can fill` });
  for (const key of Object.keys(parsed.data.fieldHints))
    if (!fields.has(key))
      issues.push({ path: `fieldHints.${key}`, message: `${type.key} has no field ${key}` });
  if (issues.length > 0)
    throw new ValidationError('AI parser does not fit the entity type', issues);
  return parsed.data;
}
