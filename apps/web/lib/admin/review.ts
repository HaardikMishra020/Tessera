/**
 * Pure helpers behind the review queue (Spec 03, R3.20, R3.21, R3.24): the API's view types, the
 * correction form's state and its conversion to the values `POST /review-items/:id/approve`
 * takes, corrected detection, error mapping and evidence per field. Nothing here fetches or
 * touches React.
 */

export type ReviewStatus = 'pending' | 'approved' | 'rejected';
export type ReviewReason = 'below_threshold' | 'unreadable_pages' | 'invalid';

export interface ReviewEvidence {
  field: string;
  page: number;
  text: string;
}

export interface ReviewError {
  field: string | null;
  message: string;
}

/** The entity type field the form edits; the subset of `@tessera/schemas` Field the form reads. */
export interface ReviewField {
  key: string;
  name: string;
  type: string;
  required?: boolean;
  description?: string;
  referenceTo?: string;
  currency?: string;
  unit?: string;
  options?: { values?: string[] };
}

export interface ReviewItemView {
  id: string;
  status: ReviewStatus;
  reason: ReviewReason;
  reasonText: string;
  values: Record<string, unknown>;
  confidence: number;
  evidence: ReviewEvidence[];
  page: number | null;
  errors: ReviewError[];
  source: { id: string; name: string; connectorType: string };
  entityType: { id: string; key: string; name: string };
  runId: string | null;
  parser: { id: string | null; version: number };
  candidateIndex: number;
  document: {
    rawRecordId: string;
    fileName: string | null;
    contentType: string | null;
    pageCount: number | null;
    downloadPath: string | null;
  };
  decidedBy: { id: string | null; email: string | null } | null;
  decidedAt: string | null;
  decisionReason: string | null;
  recordId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewItemDetail extends ReviewItemView {
  fields: ReviewField[];
}

export interface ReviewItemPage {
  total: number;
  limit: number;
  offset: number;
  items: ReviewItemView[];
}

export interface PendingReviewCount {
  sourceId: string;
  sourceName: string;
  entityTypeId: string;
  entityTypeKey: string;
  pending: number;
}

export interface ReviewCounts {
  total: number;
  counts: PendingReviewCount[];
}

export interface ReviewApproval {
  item: ReviewItemView;
  record: {
    id: string;
    entityType: string;
    created: boolean;
    confidence: number;
    corrected: boolean;
    data: Record<string, unknown>;
  };
}

export const REASON_LABELS: Readonly<Record<ReviewReason, string>> = {
  below_threshold: 'Below threshold',
  unreadable_pages: 'Unreadable pages',
  invalid: 'Invalid',
};

export const STATUS_LABELS: Readonly<Record<ReviewStatus, string>> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
};

// ---------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------

export interface ReviewFilters {
  status: ReviewStatus | 'all';
  sourceId: string | null;
  entityType: string | null;
}

const STATUSES: readonly (ReviewStatus | 'all')[] = ['pending', 'approved', 'rejected', 'all'];

/** The list's filters from the page's search parameters; anything unknown falls back to pending. */
export function reviewFilters(
  params: Record<string, string | string[] | undefined>,
): ReviewFilters {
  const one = (k: string): string | null => {
    const v = params[k];
    const s = Array.isArray(v) ? v[0] : v;
    return typeof s === 'string' && s.trim() !== '' ? s.trim() : null;
  };
  const status = one('status');
  return {
    status: STATUSES.find((s) => s === status) ?? 'pending',
    sourceId: one('sourceId'),
    entityType: one('entityType'),
  };
}

/** `?status=…&sourceId=…&entityType=…` for the API or a page link; pending is the default. */
export function reviewQuery(
  filters: ReviewFilters,
  extra: Record<string, string | number> = {},
): string {
  const q = new URLSearchParams();
  if (filters.status !== 'pending') q.set('status', filters.status);
  if (filters.sourceId) q.set('sourceId', filters.sourceId);
  if (filters.entityType) q.set('entityType', filters.entityType);
  for (const [k, v] of Object.entries(extra)) q.set(k, String(v));
  const text = q.toString();
  return text ? `?${text}` : '';
}

// ---------------------------------------------------------------------------------------------
// Correction form: values <-> form state
// ---------------------------------------------------------------------------------------------

/**
 * One field's inputs: `main` is the text, amount, value or boolean choice; `unit` is the currency
 * of a money field or the unit of a quantity field (empty otherwise).
 */
export interface FieldInput {
  main: string;
  unit: string;
}

export type ReviewFormState = Record<string, FieldInput>;

/** Fields a reviewer can correct: everything the model can fill (attachments are never read). */
export function reviewFields(fields: readonly ReviewField[]): ReviewField[] {
  return fields.filter((f) => f.type !== 'attachment');
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function text(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

function pairOf(v: unknown, mainKey: string, unitKey: string): FieldInput {
  if (isObject(v)) return { main: text(v[mainKey]), unit: text(v[unitKey]) };
  return { main: text(v), unit: '' };
}

/** The form's starting state: the values as extracted, one input pair per correctable field. */
export function formStateOf(
  fields: readonly ReviewField[],
  values: Readonly<Record<string, unknown>>,
): ReviewFormState {
  const state: ReviewFormState = {};
  for (const f of reviewFields(fields)) {
    const v = values[f.key];
    switch (f.type) {
      case 'money':
        state[f.key] = pairOf(v, 'amount', 'currency');
        break;
      case 'quantity':
        state[f.key] = pairOf(v, 'value', 'unit');
        break;
      case 'boolean':
        state[f.key] = { main: v === true ? 'true' : v === false ? 'false' : text(v), unit: '' };
        break;
      default:
        state[f.key] = { main: text(v), unit: '' };
    }
  }
  return state;
}

/**
 * The complete values the form holds, in the shape the model writes them (money `{amount,
 * currency?}` and quantity `{value, unit?}` as decimal text, references as natural-key text,
 * whole numbers as numbers). Empty inputs leave the field out; keys the form does not edit are
 * carried over from the original values unchanged. Text the API cannot read (a whole number that
 * is not one) is sent as typed so the API's validation names the field.
 */
export function valuesOf(
  fields: readonly ReviewField[],
  state: Readonly<ReviewFormState>,
  original: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const edited = new Set(reviewFields(fields).map((f) => f.key));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(original)) if (!edited.has(k)) out[k] = v;
  for (const f of reviewFields(fields)) {
    const input = state[f.key] ?? { main: '', unit: '' };
    const main = input.main.trim();
    const unit = input.unit.trim();
    switch (f.type) {
      case 'money':
        if (main !== '' || unit !== '')
          out[f.key] = { amount: main, ...(unit !== '' ? { currency: unit } : {}) };
        break;
      case 'quantity':
        if (main !== '' || unit !== '')
          out[f.key] = { value: main, ...(unit !== '' ? { unit } : {}) };
        break;
      case 'integer':
        if (main !== '') out[f.key] = /^-?\d+$/.test(main) ? Number(main) : main;
        break;
      case 'boolean':
        if (main === 'true') out[f.key] = true;
        else if (main === 'false') out[f.key] = false;
        else if (main !== '') out[f.key] = main;
        break;
      default:
        if (main !== '') out[f.key] = main;
    }
  }
  return out;
}

/** JSON with object keys sorted, so two value sets compare by content. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** True when the reviewer changed anything: approval then sends the values (confidence 1). */
export function isCorrected(
  original: Readonly<Record<string, unknown>>,
  values: Readonly<Record<string, unknown>>,
): boolean {
  return canonicalJson(original) !== canonicalJson(values);
}

/** The keys of the fields whose submitted value differs from the extracted one. */
export function changedFields(
  fields: readonly ReviewField[],
  original: Readonly<Record<string, unknown>>,
  values: Readonly<Record<string, unknown>>,
): string[] {
  return reviewFields(fields)
    .filter((f) => canonicalJson(original[f.key] ?? null) !== canonicalJson(values[f.key] ?? null))
    .map((f) => f.key);
}

/** `type="date"` only for ISO dates (or nothing yet); any other text stays editable as text. */
export function inputTypeOf(field: ReviewField, input: FieldInput): 'date' | 'text' {
  if (field.type === 'date')
    return input.main === '' || /^\d{4}-\d{2}-\d{2}$/.test(input.main) ? 'date' : 'text';
  return 'text';
}

/** A short hint under the input: what the API expects for this kind of field. */
export function fieldHint(field: ReviewField): string {
  switch (field.type) {
    case 'money':
      return field.currency
        ? `Amount as a decimal; the currency is ${field.currency}.`
        : 'Amount as a decimal, and its ISO currency code.';
    case 'quantity':
      return field.unit ? `Decimal value in ${field.unit}.` : 'Decimal value and its unit.';
    case 'reference':
      return `The identifying text of the ${field.referenceTo ?? 'referenced'} record.`;
    case 'date':
      return 'A date, YYYY-MM-DD.';
    case 'timestamp':
      return 'Date and time with offset, for example 2026-12-18T09:00:00Z.';
    case 'integer':
      return 'A whole number.';
    case 'decimal':
      return 'A decimal number written with a dot.';
    case 'category': {
      const values = field.options?.values ?? [];
      return values.length > 0 ? `One of: ${values.join(', ')}.` : 'A short label.';
    }
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------------------------
// Errors, evidence and confidence
// ---------------------------------------------------------------------------------------------

export interface FieldErrors {
  byField: Record<string, string[]>;
  /** Messages that name no field of the form. */
  general: string[];
}

/**
 * API issues (`{path, message}`, where path is a field key, `values.<key>` from body validation,
 * or empty) and an item's stored errors (`{field, message}`) mapped onto the form's fields.
 */
export function fieldErrors(
  fields: readonly ReviewField[],
  issues: readonly ({ path: string; message: string } | ReviewError)[],
): FieldErrors {
  const keys = new Set(fields.map((f) => f.key));
  const out: FieldErrors = { byField: {}, general: [] };
  for (const issue of issues) {
    const raw = 'path' in issue ? issue.path : (issue.field ?? '');
    const path = raw.startsWith('values.') ? raw.slice('values.'.length) : raw;
    const key = path.split('.')[0] ?? '';
    if (key !== '' && keys.has(key)) (out.byField[key] ??= []).push(issue.message);
    else out.general.push(path !== '' ? `${path}: ${issue.message}` : issue.message);
  }
  return out;
}

/** Evidence grouped by field, in page order. */
export function evidenceByField(
  evidence: readonly ReviewEvidence[],
): Record<string, ReviewEvidence[]> {
  const out: Record<string, ReviewEvidence[]> = {};
  for (const e of [...evidence].sort((a, b) => a.page - b.page)) (out[e.field] ??= []).push(e);
  return out;
}

/** `0.55` → `55%`. */
export function formatConfidence(confidence: number): string {
  return `${Math.round(confidence * 100)}%`;
}

/** High from 0.8 (the default threshold), medium from 0.5, low below. */
export function confidenceLevel(confidence: number): 'high' | 'medium' | 'low' {
  if (confidence >= 0.8) return 'high';
  if (confidence >= 0.5) return 'medium';
  return 'low';
}

/** The document route opened at a page (`#page=n` works in the browsers' built-in PDF viewers). */
export function documentHref(item: ReviewItemView, page: number | null = item.page): string | null {
  if (!item.document.downloadPath) return null;
  const base = `/api/v1${item.document.downloadPath}`;
  return page !== null && page > 0 ? `${base}#page=${page}` : base;
}

/** A short line for a value in the list: money and quantity as "amount currency". */
export function displayValue(value: unknown): string {
  if (isObject(value)) {
    if ('amount' in value) return [text(value['amount']), text(value['currency'])].join(' ').trim();
    if ('value' in value) return [text(value['value']), text(value['unit'])].join(' ').trim();
  }
  return text(value);
}

/**
 * Where to go after a decision: the next item after the current one in the list, else the one
 * before it, else nothing (the queue is empty).
 */
export function nextPendingId(ids: readonly string[], currentId: string): string | null {
  const i = ids.indexOf(currentId);
  const rest = ids.filter((id) => id !== currentId);
  if (rest.length === 0) return null;
  if (i < 0) return rest[0] ?? null;
  return rest[i] ?? rest[i - 1] ?? null;
}
