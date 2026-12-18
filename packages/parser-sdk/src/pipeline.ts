import { createHash } from 'node:crypto';
import type { EntityType, Field } from '@tessera/schemas';
import { normaliseValue, DEFAULT_LOCALE, type NormaliseLocale } from './normalise';

/** What a parser produces for one raw record: a would-be record of one entity type (Spec 01, 5.2). */
export interface CandidateRecord {
  entityTypeId: string;
  data: Record<string, unknown>;
  confidence: number;
  rawRecordId: string | null;
}

export interface CandidateError {
  field: string | null;
  message: string;
}

export interface PreparedRecord {
  entityTypeId: string;
  data: Record<string, unknown>;
  naturalKeyHash: string;
  confidence: number;
  rawRecordId: string | null;
  validFrom: string | null;
}

export interface RejectedCandidate {
  candidate: CandidateRecord;
  errors: CandidateError[];
}

export interface WriteReport {
  created: number;
  merged: number;
  rejected: number;
  rejections: RejectedCandidate[];
}

/**
 * The store the pipeline writes through. @tessera/db implements it over Postgres; tests use an
 * in-memory version. Everything here runs inside the caller's tenant scope.
 */
export interface RecordStore {
  entityTypeById(id: string): Promise<EntityType | null>;
  entityTypeByKey(key: string): Promise<{ id: string; definition: EntityType } | null>;
  /** Record id for a natural-key hash of an entity type, used to resolve reference fields. */
  recordIdByNaturalKey(entityTypeId: string, naturalKeyHash: string): Promise<string | null>;
  /** Upsert on (entity type, natural key hash): new rows are created, matches are merged. */
  upsert(
    prepared: PreparedRecord[],
    parserId: string | null,
  ): Promise<{ created: number; merged: number }>;
  reject(
    rejections: RejectedCandidate[],
    parserId: string | null,
    runId: string | null,
  ): Promise<void>;
}

export interface WriteOptions {
  locale?: NormaliseLocale;
  parserId?: string | null;
  runId?: string | null;
  /** Validate and normalise only; nothing is written. Used by the mapping preview (R1.23). */
  dryRun?: boolean;
}

/** Marker a parser puts on a field whose transform failed, so the rejection carries that message. */
export const TRANSFORM_ERROR = '__transformError';

/** Stable hash of the natural key values: the same values always produce the same hash. */
export function naturalKeyHash(
  entityTypeId: string,
  naturalKey: readonly string[],
  data: Record<string, unknown>,
): string {
  const parts = naturalKey.map((k) => JSON.stringify(normaliseForHash(data[k])));
  return createHash('sha256')
    .update(`${entityTypeId}\n${parts.join('\u0000')}`)
    .digest('hex');
}

function normaliseForHash(v: unknown): unknown {
  if (typeof v === 'string') return v.trim().toLowerCase();
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, val]) => [k, normaliseForHash(val)]),
    );
  }
  return v;
}

/** Hash a single natural-key text value against a target type, for reference resolution. */
export function referenceHash(target: EntityType & { id: string }, text: string): string | null {
  const [only, ...rest] = target.naturalKey;
  if (!only || rest.length > 0) return null;
  return naturalKeyHash(target.id, target.naturalKey, { [only]: text });
}

interface ValidatedCandidate {
  kind: 'validated';
  candidate: CandidateRecord;
  entityType: EntityType;
  data: Record<string, unknown>;
  errors: CandidateError[];
}

async function validateAndNormalise(
  candidate: CandidateRecord,
  store: RecordStore,
  locale: NormaliseLocale,
  typeCache: Map<string, EntityType | null>,
): Promise<ValidatedCandidate | ({ kind: 'rejected' } & RejectedCandidate)> {
  let entityType = typeCache.get(candidate.entityTypeId);
  if (entityType === undefined) {
    entityType = await store.entityTypeById(candidate.entityTypeId);
    typeCache.set(candidate.entityTypeId, entityType);
  }
  if (!entityType) {
    return {
      kind: 'rejected',
      candidate,
      errors: [{ field: null, message: `unknown entity type ${candidate.entityTypeId}` }],
    };
  }

  const errors: CandidateError[] = [];
  const data: Record<string, unknown> = {};
  const fieldsByKey = new Map<string, Field>(entityType.fields.map((f) => [f.key, f]));
  for (const key of Object.keys(candidate.data)) {
    if (!fieldsByKey.has(key))
      errors.push({ field: key, message: 'not a field of this entity type' });
  }
  for (const field of entityType.fields) {
    const raw = candidate.data[field.key];
    if (raw && typeof raw === 'object' && TRANSFORM_ERROR in raw) {
      errors.push({
        field: field.key,
        message: String((raw as Record<string, unknown>)[TRANSFORM_ERROR]),
      });
      continue;
    }
    const result = normaliseValue(field, raw, locale);
    if (!result.ok) {
      errors.push({ field: field.key, message: result.error });
      continue;
    }
    if (result.value === null) {
      if (field.required) errors.push({ field: field.key, message: 'required' });
      continue;
    }
    data[field.key] = result.value;
  }
  for (const k of entityType.naturalKey) {
    if (data[k] === undefined && !errors.some((e) => e.field === k)) {
      errors.push({ field: k, message: 'natural key value missing' });
    }
  }
  if (!(candidate.confidence >= 0 && candidate.confidence <= 1)) {
    errors.push({ field: null, message: 'confidence must be within 0..1' });
  }
  return { kind: 'validated', candidate, entityType, data, errors };
}

/** Replace `{ naturalKey }` placeholders in reference fields with record ids of the target type. */
async function resolveReferences(
  v: ValidatedCandidate,
  store: RecordStore,
  targetCache: Map<string, (EntityType & { id: string }) | null>,
): Promise<void> {
  for (const field of v.entityType.fields) {
    if (field.type !== 'reference') continue;
    const value = v.data[field.key];
    if (!value || typeof value !== 'object' || !('naturalKey' in value)) continue;
    const text = String((value as { naturalKey: unknown }).naturalKey);
    const targetKey = field.referenceTo ?? '';
    let target = targetCache.get(targetKey);
    if (target === undefined) {
      const found = await store.entityTypeByKey(targetKey);
      target = found ? { ...found.definition, id: found.id } : null;
      targetCache.set(targetKey, target);
    }
    if (!target) {
      v.errors.push({ field: field.key, message: `reference target ${targetKey} does not exist` });
      continue;
    }
    const hash = referenceHash(target, text);
    if (!hash) {
      v.errors.push({
        field: field.key,
        message: `cannot resolve "${text}": ${targetKey} has a composite natural key`,
      });
      continue;
    }
    const id = await store.recordIdByNaturalKey(target.id, hash);
    if (!id) {
      v.errors.push({
        field: field.key,
        message: `no ${targetKey} record with natural key "${text}"`,
      });
      continue;
    }
    v.data[field.key] = id;
  }
}

/** Caches one batch shares while it validates: entity types by id and reference targets by key. */
interface PrepareCaches {
  types: Map<string, EntityType | null>;
  targets: Map<string, (EntityType & { id: string }) | null>;
}

function newCaches(): PrepareCaches {
  return { types: new Map(), targets: new Map() };
}

/** The outcome of validating, normalising and resolving one candidate. */
export type PrepareResult =
  { ok: true; prepared: PreparedRecord } | { ok: false; rejection: RejectedCandidate };

async function prepareWith(
  candidate: CandidateRecord,
  store: RecordStore,
  locale: NormaliseLocale,
  caches: PrepareCaches,
): Promise<PrepareResult> {
  const v = await validateAndNormalise(candidate, store, locale, caches.types);
  if (v.kind === 'rejected')
    return { ok: false, rejection: { candidate: v.candidate, errors: v.errors } };
  if (v.errors.length === 0) await resolveReferences(v, store, caches.targets);
  if (v.errors.length > 0) return { ok: false, rejection: { candidate, errors: v.errors } };
  const hash = naturalKeyHash(candidate.entityTypeId, v.entityType.naturalKey, v.data);
  const timeValue = v.entityType.timeField ? v.data[v.entityType.timeField] : undefined;
  const validFrom = typeof timeValue === 'string' ? new Date(timeValue).toISOString() : null;
  return {
    ok: true,
    prepared: {
      entityTypeId: candidate.entityTypeId,
      data: v.data,
      naturalKeyHash: hash,
      confidence: candidate.confidence,
      rawRecordId: candidate.rawRecordId,
      validFrom,
    },
  };
}

/**
 * Validate, normalise and resolve the references of one candidate without writing it: the first
 * half of the pipeline, for a caller that writes a single record itself (the review queue's
 * approval, Spec 03 R3.21).
 */
export async function prepareCandidate(
  candidate: CandidateRecord,
  store: RecordStore,
  locale: NormaliseLocale = DEFAULT_LOCALE,
): Promise<PrepareResult> {
  return prepareWith(candidate, store, locale, newCaches());
}

/**
 * The validate → normalise → deduplicate pipeline (R1.18 to R1.20). Rejections never stop the
 * batch; they are written to rejected_records with their errors and reported back.
 */
export async function writeCandidates(
  candidates: readonly CandidateRecord[],
  store: RecordStore,
  options: WriteOptions = {},
): Promise<WriteReport> {
  const locale = options.locale ?? DEFAULT_LOCALE;
  const caches = newCaches();
  const rejections: RejectedCandidate[] = [];
  const prepared: PreparedRecord[] = [];
  // Natural-key duplicates inside one batch merge in memory first, so one upsert statement never
  // touches the same row twice.
  const byHash = new Map<string, PreparedRecord>();

  for (const candidate of candidates) {
    const result = await prepareWith(candidate, store, locale, caches);
    if (!result.ok) {
      rejections.push(result.rejection);
      continue;
    }
    const row = result.prepared;
    const existing = byHash.get(row.naturalKeyHash);
    if (existing) {
      existing.data = { ...existing.data, ...row.data };
      existing.confidence = Math.min(existing.confidence, row.confidence);
      continue;
    }
    byHash.set(row.naturalKeyHash, row);
    prepared.push(row);
  }

  if (options.dryRun)
    return { created: prepared.length, merged: 0, rejected: rejections.length, rejections };
  const counts =
    prepared.length > 0
      ? await store.upsert(prepared, options.parserId ?? null)
      : { created: 0, merged: 0 };
  if (rejections.length > 0)
    await store.reject(rejections, options.parserId ?? null, options.runId ?? null);
  return { ...counts, rejected: rejections.length, rejections };
}
