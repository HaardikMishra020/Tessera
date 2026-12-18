/**
 * Pure helpers behind the records list and its lineage drawer (Spec 02, R2.24): the API's view
 * types and the wording that makes a record's origin readable at a glance. Nothing here fetches
 * or touches React.
 */

export interface RecordView {
  id: string;
  data: Record<string, unknown>;
  confidence: number;
  validFrom: string | null;
  updatedAt: string;
}

export interface RecordPageView {
  total: number;
  items: RecordView[];
}

export interface LineageParserView {
  id: string;
  kind: string;
  version: number;
  updatedAt: string;
}

export interface LineageEntryView {
  rawRecordId: string;
  externalId: string | null;
  fetchedAt: string;
  linkedAt: string;
  payload: unknown;
  source: { id: string; name: string; connectorType: string; connectorName: string };
  run: {
    id: string;
    trigger: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
  };
  parser: LineageParserView | null;
  /** `downloadPath` is relative to `/api/v1`. */
  file: { name: string; downloadPath: string } | null;
}

export interface RecordLineageView {
  record: {
    id: string;
    entityType: string;
    data: Record<string, unknown>;
    confidence: number;
    validFrom: string | null;
    createdAt: string;
    updatedAt: string;
  };
  parser: (LineageParserView & { changedSinceWrite: boolean }) | null;
  merged: boolean;
  sources: LineageEntryView[];
}

/** One field value as text: money as "1250.5 GBP", lists joined, objects as compact JSON. */
export function formatFieldValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(formatFieldValue).join(', ');
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (Object.keys(o).length === 2 && 'amount' in o && 'currency' in o)
      return `${formatFieldValue(o['amount'])} ${formatFieldValue(o['currency'])}`;
    return JSON.stringify(o);
  }
  return String(value);
}

const TRIGGER_LABELS: Readonly<Record<string, string>> = {
  schedule: 'Scheduled run',
  manual: 'Run now',
  event: 'Event',
  upload: 'File upload',
  replay: 'Replay',
};

/** How a run started, in words. Unknown triggers show as they are. */
export function triggerLabel(trigger: string): string {
  return TRIGGER_LABELS[trigger] ?? trigger;
}

const PARSER_KIND_LABELS: Readonly<Record<string, string>> = {
  mapping: 'Mapping',
  ai: 'AI parser',
  code: 'Code parser',
};

/** "Mapping v3", plus a note when the parser has been edited since it wrote the record. */
export function parserLabel(
  parser: (LineageParserView & { changedSinceWrite?: boolean }) | null,
): string {
  if (!parser) return 'No parser (written directly)';
  const base = `${PARSER_KIND_LABELS[parser.kind] ?? parser.kind} v${parser.version}`;
  return parser.changedSinceWrite ? `${base} (edited since this record was written)` : base;
}

/** Confidence as a whole percentage. */
export function confidenceLabel(confidence: number): string {
  return `${Math.round(confidence * 100)}%`;
}

/**
 * One sentence for the top of the drawer: "From 1 raw record: Movements API (REST API)." or
 * "Merged from 2 raw records: parties.csv (File upload) and Parties API (REST API)."
 */
export function lineageHeadline(lineage: RecordLineageView): string {
  const n = lineage.sources.length;
  if (n === 0) return 'Written directly through the API; no raw record behind it.';
  const parts = lineage.sources.map(
    (s) => `${s.file?.name ?? s.source.name} (${s.source.connectorName})`,
  );
  const list =
    parts.length === 1
      ? (parts[0] ?? '')
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1] ?? ''}`;
  return `${lineage.merged ? 'Merged from' : 'From'} ${n} raw record${n === 1 ? '' : 's'}: ${list}.`;
}

/** The raw payload, indented for reading. */
export function formatPayload(payload: unknown): string {
  if (payload === null || payload === undefined) return '(no payload)';
  return JSON.stringify(payload, null, 2);
}

/** The columns of the records table: the entity type's fields, or the keys the records carry. */
export function recordColumns(
  fields: readonly { key: string; name: string }[],
  rows: readonly RecordView[],
): { key: string; name: string }[] {
  if (fields.length > 0) return fields.map((f) => ({ key: f.key, name: f.name }));
  const keys = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r.data)) keys.add(k);
  return [...keys].map((k) => ({ key: k, name: k }));
}
