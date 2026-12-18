/**
 * The configuration assistant and its approval queue in the admin console (Spec 06, R6.9 to R6.18).
 * The view types mirror `ProposalView` and `ProposalSummary` of apps/api/src/assistant; the
 * documents inside a proposal are validated by @tessera/schemas on the API, so the console reads
 * them as JSON and only looks at the few properties it summarises.
 */
import type { MappingPreview } from './types';

export type ProposalRequestKind =
  'mapping' | 'entity_type' | 'metric' | 'dimension' | 'page' | 'auto';
export type ProposalStatus = 'proposed' | 'invalid' | 'failed' | 'approved' | 'rejected';
export type ProposalObjectKind = 'entity_type' | 'metric' | 'dimension' | 'page' | 'mapping';

export interface ProposalIssueView {
  path: string;
  message: string;
}

export interface ProposedObjectView {
  kind: string;
  sourceId?: string;
  document: unknown;
}

export interface ObjectOutcomeView {
  index: number;
  kind: string;
  key: string;
  action: 'create' | 'update';
}

export interface CreatedObjectView extends ObjectOutcomeView {
  id: string | null;
  version: number;
  sourceId?: string;
}

export interface ApprovalErrorView {
  code: string;
  message: string;
  object: { index: number; kind: string; key: string } | null;
  issues: ProposalIssueView[];
  at: string;
}

export interface ProposalView {
  id: string;
  kind: ProposalRequestKind;
  purpose: string;
  status: ProposalStatus;
  instruction: string;
  sourceId: string | null;
  entityType: string | null;
  proposal: { explanation: string; objects: ProposedObjectView[] } | null;
  validation: {
    valid: boolean;
    issues: ProposalIssueView[];
    warnings: ProposalIssueView[];
    objects: ObjectOutcomeView[];
    mappingPreview?: MappingPreview;
  };
  contextSummary: Record<string, unknown>;
  error: { code: string; message: string } | null;
  approvalError: ApprovalErrorView | null;
  provider: string | null;
  model: string | null;
  attempts: number;
  usageId: string | null;
  requestedBy: { type: string; id: string | null };
  reviewedBy: string | null;
  reviewedAt: string | null;
  reason: string | null;
  createdObjects: CreatedObjectView[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProposalSummaryView {
  id: string;
  kind: ProposalRequestKind;
  status: ProposalStatus;
  instruction: string;
  objects: { kind: string; key: string; action: 'create' | 'update' }[];
  issueCount: number;
  requestedBy: { type: string; id: string | null };
  createdAt: string;
}

/** The kinds a request may ask for, in the order the request form offers them. */
export const REQUEST_KINDS: readonly { value: ProposalRequestKind; label: string }[] = [
  { value: 'auto', label: 'Let the assistant decide' },
  { value: 'page', label: 'A dashboard page' },
  { value: 'metric', label: 'A metric' },
  { value: 'dimension', label: 'A dimension' },
  { value: 'entity_type', label: 'An entity type' },
  { value: 'mapping', label: 'A mapping for a source' },
];

export const PROPOSAL_STATUS_ORDER: readonly ProposalStatus[] = [
  'proposed',
  'invalid',
  'failed',
  'approved',
  'rejected',
];

const STATUS_LABELS: Record<ProposalStatus, string> = {
  proposed: 'Awaiting review',
  invalid: 'Invalid',
  failed: 'Failed',
  approved: 'Approved',
  rejected: 'Rejected',
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as ProposalStatus] ?? status;
}

const OBJECT_KIND_LABELS: Record<string, string> = {
  entity_type: 'Entity type',
  metric: 'Metric',
  dimension: 'Dimension',
  page: 'Page',
  mapping: 'Mapping',
};

export function objectKindLabel(kind: string): string {
  return OBJECT_KIND_LABELS[kind] ?? kind;
}

export function requestKindLabel(kind: string): string {
  return REQUEST_KINDS.find((k) => k.value === kind)?.label ?? kind;
}

/** What creating a proposal failed with, in plain words for the requester (R6.9, R6.11). */
export function requestErrorMessage(failure: { status: number; message: string }): string {
  switch (failure.status) {
    case 429:
      return `The assistant has reached this tenant's AI limit for the month, so nothing was generated. ${failure.message} Ask a platform administrator to raise the limit, or try again next month.`;
    case 422:
      return `The AI model declined this request, so nothing was proposed. Rephrase the instruction and try again. (${failure.message})`;
    case 502:
    case 503:
    case 504:
      return `The AI provider could not be reached or gave an error, so nothing was proposed. Try again in a moment. (${failure.message})`;
    case 404:
      return `The source was not found; it may have been deleted. (${failure.message})`;
    case 403:
      return `You do not have permission to make this request. (${failure.message})`;
    case 400:
      return `The request was not accepted: ${failure.message}`;
    default:
      return failure.message;
  }
}

/** Where an object an approval created as a draft is reviewed, edited and published. */
export function createdObjectHref(created: {
  kind: string;
  key: string;
  sourceId?: string | undefined;
}): string | null {
  const key = encodeURIComponent(created.key);
  switch (created.kind) {
    case 'page':
      return `/admin/pages/${key}/build`;
    case 'metric':
      return `/admin/semantic/metrics/${key}`;
    case 'dimension':
      return `/admin/semantic/dimensions/${key}`;
    case 'entity_type':
      return `/admin/entity-types/${key}`;
    case 'mapping':
      return created.sourceId
        ? `/admin/sources/${encodeURIComponent(created.sourceId)}#mapping`
        : null;
    default:
      return null;
  }
}

/** The issues whose path lies inside object `index` (`objects.<index>` or below). */
export function issuesForObject(
  issues: readonly ProposalIssueView[],
  index: number,
): ProposalIssueView[] {
  const prefix = `objects.${index}`;
  return issues.filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`));
}

/** The issues that belong to no single object (the explanation, the object list as a whole). */
export function proposalLevelIssues(issues: readonly ProposalIssueView[]): ProposalIssueView[] {
  return issues.filter((i) => !/^objects\.\d+(\.|$)/.test(i.path));
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** The key a proposed object would be saved under; for a mapping, its target entity type. */
export function objectKey(object: ProposedObjectView): string {
  const doc = isRecord(object.document) ? object.document : {};
  if (object.kind === 'mapping') return text(doc['entityType']) ?? '';
  return text(doc['key']) ?? '';
}

/** Readable lines describing a proposed object, shown above its JSON (R6.14). */
export function objectSummary(object: ProposedObjectView): string[] {
  const doc = isRecord(object.document) ? object.document : {};
  const lines: string[] = [];
  const name = text(doc['name']) ?? text(doc['title']);
  if (name) lines.push(`Name: ${name}`);
  const description = text(doc['description']);
  if (description) lines.push(description);
  switch (object.kind) {
    case 'entity_type': {
      const fields = Array.isArray(doc['fields']) ? doc['fields'].filter(isRecord) : [];
      lines.push(
        `${fields.length} field${fields.length === 1 ? '' : 's'}: ${fields
          .map((f) => `${text(f['key']) ?? '?'} (${text(f['type']) ?? '?'})`)
          .join(', ')}`,
      );
      const naturalKey = Array.isArray(doc['naturalKey']) ? doc['naturalKey'] : [];
      if (naturalKey.length > 0) lines.push(`Identified by: ${naturalKey.join(', ')}`);
      const timeField = text(doc['timeField']);
      if (timeField) lines.push(`Time field: ${timeField}`);
      break;
    }
    case 'metric': {
      const formula = text(doc['formula']);
      if (formula) lines.push(`Formula: ${formula}`);
      const aggregation = text(doc['aggregation']);
      const entityType = text(doc['entityType']) ?? '?';
      const field = text(doc['field']);
      if (aggregation)
        lines.push(
          `Aggregation: ${aggregation} ${field ? `of ${entityType}.${field}` : `of ${entityType} records`}`,
        );
      const filters = Array.isArray(doc['filters']) ? doc['filters'].length : 0;
      if (filters > 0) lines.push(`${filters} filter${filters === 1 ? '' : 's'}`);
      const format = isRecord(doc['format']) ? text(doc['format']['kind']) : null;
      if (format) lines.push(`Format: ${format}`);
      break;
    }
    case 'dimension': {
      const entityType = text(doc['entityType']);
      const field = text(doc['field']);
      if (entityType && field) lines.push(`Groups by ${entityType}.${field}`);
      break;
    }
    case 'page': {
      const widgets = Array.isArray(doc['widgets']) ? doc['widgets'].filter(isRecord) : [];
      const types = widgets.map((w) => text(w['type']) ?? '?');
      lines.push(
        `${widgets.length} widget${widgets.length === 1 ? '' : 's'}${types.length > 0 ? `: ${types.join(', ')}` : ''}`,
      );
      const filters = Array.isArray(doc['filters']) ? doc['filters'].filter(isRecord) : [];
      if (filters.length > 0)
        lines.push(
          `Page filters: ${filters.map((f) => text(f['label']) ?? text(f['dimension']) ?? '?').join(', ')}`,
        );
      const permission = text(doc['permission']);
      if (permission) lines.push(`Needs permission: ${permission}`);
      break;
    }
    case 'mapping': {
      const entityType = text(doc['entityType']);
      if (entityType) lines.push(`Maps the source's records to ${entityType}`);
      const columns = Array.isArray(doc['columns']) ? doc['columns'].filter(isRecord) : [];
      if (columns.length > 0)
        lines.push(
          `Columns: ${columns.map((c) => `${text(c['source']) ?? '?'} → ${text(c['target']) ?? '?'}`).join(', ')}`,
        );
      break;
    }
    default:
      break;
  }
  return lines;
}

/** Plain arrays, so the references can be passed from a server page to a client component. */
export interface PendingReferences {
  keys: readonly string[];
  prefixes: readonly string[];
}

/**
 * Keys the proposal itself would create: metrics and dimensions by key, entity types as the prefix
 * of their fields (`<type>.`). Until approval none of them exists, so a widget whose query or
 * options name one cannot be queried yet.
 */
export function pendingReferences(
  objects: readonly ProposedObjectView[],
  outcomes: readonly ObjectOutcomeView[],
): PendingReferences {
  const keys: string[] = [];
  const prefixes: string[] = [];
  objects.forEach((object, index) => {
    const outcome = outcomes.find((o) => o.index === index);
    if (outcome && outcome.action !== 'create') return;
    const key = objectKey(object);
    if (!key) return;
    if ((object.kind === 'metric' || object.kind === 'dimension') && !keys.includes(key))
      keys.push(key);
    if (object.kind === 'entity_type') prefixes.push(`${key}.`);
  });
  return { keys, prefixes };
}

function strings(value: unknown, out: string[]): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (isRecord(value)) for (const v of Object.values(value)) strings(v, out);
  return out;
}

/**
 * Whether a proposed page's widget can be previewed with a live query (R6.14): not when its query
 * or options name a metric, dimension or entity type the same proposal has yet to create. Returns
 * the keys that are missing, empty when the widget is previewable.
 */
export function unpreviewableReferences(
  widget: { query?: unknown; options?: unknown },
  pending: PendingReferences,
): string[] {
  const found = new Set<string>();
  for (const s of strings([widget.query, widget.options], [])) {
    if (pending.keys.includes(s)) found.add(s);
    else if (pending.prefixes.some((p) => s.startsWith(p))) found.add(s);
  }
  return [...found];
}

/**
 * Who wrote a configuration version, for page history: an assistant version names its proposal and
 * the approver (Spec 06 gate step 3); a human one its author.
 */
export function authorLabel(
  author: { type: string; id: string | null; generationId?: string | null | undefined },
  names: ReadonlyMap<string, string> = new Map(),
): string {
  const who = author.id ? (names.get(author.id) ?? author.id) : null;
  if (author.type === 'ai') {
    const proposal = author.generationId ? ` (proposal ${author.generationId.slice(0, 8)})` : '';
    return `Proposed by the assistant${proposal}, approved by ${who ?? 'an unknown user'}`;
  }
  return who ? `${author.type} ${who}` : author.type;
}

/** The newest proposals the signed-in user requested, for the assistant screen. */
export function recentFor(
  summaries: readonly ProposalSummaryView[],
  actorId: string | null,
  limit = 10,
): ProposalSummaryView[] {
  if (!actorId) return [];
  return summaries.filter((s) => s.requestedBy.id === actorId).slice(0, limit);
}

export function formatWhen(iso: string | null): string {
  return iso ? iso.slice(0, 19).replace('T', ' ') : '';
}
