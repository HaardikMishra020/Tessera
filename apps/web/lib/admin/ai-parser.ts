import { DEFAULT_CONFIDENCE_THRESHOLD, type AiParser } from '@tessera/schemas';

/**
 * Pure helpers behind a file source's AI parser section and file drop (Spec 03, R3.13, R3.17,
 * R3.23): the editor's draft and the definition it saves, the preview and upload views the API
 * returns. Nothing here fetches or touches React.
 */

/** What the editor holds: text inputs, converted to a definition on preview and save. */
export interface AiParserDraft {
  entityType: string;
  instruction: string;
  /** The threshold as typed, 0 to 1. */
  threshold: string;
  hints: Record<string, { description: string; example: string }>;
}

/** One candidate of `POST /sources/:id/parser/preview` for an AI parser. */
export interface AiPreviewCandidate {
  index: number;
  values: Record<string, unknown>;
  confidence: number;
  evidence: { field: string; page: number; text: string }[];
  page: number | null;
  status: 'write' | 'review';
  reason: 'below_threshold' | 'unreadable_pages' | 'invalid' | null;
  reasonText: string | null;
  errors: { field: string | null; message: string }[];
}

export interface AiPreview {
  kind: 'ai';
  rawRecordId: string;
  fileName: string | null;
  provider: string;
  model: string;
  unreadablePages: number[];
  candidates: AiPreviewCandidate[];
  summary: { candidates: number; wouldWrite: number; wouldQueue: number };
}

/** `GET /sources/:id/documents`. */
export interface SourceDocumentView {
  rawRecordId: string;
  runId: string;
  fileName: string | null;
  contentType: string | null;
  size: number | null;
  pageCount: number | null;
  pagesWithText: number | null;
  receivedAt: string;
}

export type FileOutcome =
  | {
      fileName: string;
      status: 'accepted' | 'duplicate';
      size: number;
      contentHash: string;
      storageKey: string;
    }
  | { fileName: string; status: 'rejected'; size: number; reason: string };

/** `POST /sources/:id/files`. */
export interface FileUploadResult {
  runId: string | null;
  sourceId: string;
  files: FileOutcome[];
  accepted: number;
  duplicates: number;
  rejected: number;
  parsing: boolean;
  awaitingParser: boolean;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** True for a stored AI parser definition. */
export function isAiDefinition(definition: unknown): definition is AiParser {
  return isObject(definition) && definition['kind'] === 'ai';
}

/** The editor's starting draft: the saved AI parser, or an empty one targeting `defaultType`. */
export function draftOf(definition: unknown, defaultType: string): AiParserDraft {
  if (!isAiDefinition(definition))
    return {
      entityType: defaultType,
      instruction: '',
      threshold: String(DEFAULT_CONFIDENCE_THRESHOLD),
      hints: {},
    };
  const hints: AiParserDraft['hints'] = {};
  for (const [key, hint] of Object.entries(definition.fieldHints ?? {}))
    hints[key] = { description: hint.description ?? '', example: hint.example ?? '' };
  return {
    entityType: definition.entityType,
    instruction: definition.instruction,
    threshold: String(definition.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD),
    hints,
  };
}

/** The threshold as a number, or null when it is not one between 0 and 1. */
export function parseThreshold(text: string): number | null {
  const t = text.trim();
  if (!/^(0(\.\d+)?|1(\.0+)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return n >= 0 && n <= 1 ? n : null;
}

/**
 * The definition `PUT /sources/:id/parser` and the preview take. Empty hints are left out; an
 * unreadable threshold is sent as typed (a number when it is one) so the API names the problem.
 * Hints only for `fieldKeys` when given (a field the type no longer has is dropped).
 */
export function definitionOf(
  draft: AiParserDraft,
  fieldKeys?: readonly string[],
): Record<string, unknown> {
  const fieldHints: Record<string, { description?: string; example?: string }> = {};
  for (const [key, hint] of Object.entries(draft.hints)) {
    if (fieldKeys && !fieldKeys.includes(key)) continue;
    const description = hint.description.trim();
    const example = hint.example.trim();
    if (description === '' && example === '') continue;
    fieldHints[key] = {
      ...(description !== '' ? { description } : {}),
      ...(example !== '' ? { example } : {}),
    };
  }
  const threshold = parseThreshold(draft.threshold);
  const typed = draft.threshold.trim();
  return {
    kind: 'ai',
    entityType: draft.entityType,
    instruction: draft.instruction.trim(),
    fieldHints,
    confidenceThreshold:
      threshold ?? (typed !== '' && Number.isFinite(Number(typed)) ? Number(typed) : typed),
  };
}

/** `32 * 1024 * 1024` → `32 MB`; `1536` → `1.5 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1);
  return `${rounded} ${units[unit]}`;
}

/** One sentence for the file drop after an upload. */
export function uploadSummary(result: FileUploadResult): string {
  const parts: string[] = [];
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  parts.push(n(result.accepted, 'file accepted', 'files accepted'));
  if (result.duplicates > 0)
    parts.push(n(result.duplicates, 'duplicate skipped', 'duplicates skipped'));
  if (result.rejected > 0) parts.push(n(result.rejected, 'file rejected', 'files rejected'));
  let tail = '';
  if (result.parsing) tail = ' Extraction has started; the run below shows its progress.';
  else if (result.awaitingParser && result.accepted > 0)
    tail = ' Save a parser to extract records from them.';
  else if (result.runId === null) tail = ' Nothing was stored.';
  return `${parts.join(', ')}.${tail}`;
}
