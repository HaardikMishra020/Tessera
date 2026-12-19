/**
 * Pure helpers of the entity type form (Spec 09, R9.7 to R9.9). They keep a field's type-specific
 * options consistent with its type and keep the natural key and time field in step with the field
 * list. They never validate: the server checks the document with `entityTypeSchema`.
 */
import { SEMANTIC_FIELD_TYPES, type SemanticFieldType } from '@tessera/schemas';
import { moveItem, removeItem, replaceItem, withOptional } from './forms';

export interface CategoryOptionsDoc {
  values?: string[];
  synonyms?: Record<string, string>;
}

/** A field as the form edits it; members the form has no input for are kept by spreading. */
export interface FieldDoc {
  key: string;
  name: string;
  type: string;
  required?: boolean;
  description?: string;
  referenceTo?: string;
  currency?: string;
  unit?: string;
  options?: CategoryOptionsDoc;
  sensitive?: boolean;
}

export interface EntityTypeDoc {
  key: string;
  name: string;
  description?: string;
  archetype?: string;
  fields: FieldDoc[];
  naturalKey: string[];
  timeField?: string;
  readPermission?: string;
}

/** The template an archetype offers (`GET /entity-types/archetypes`). */
export interface ArchetypeTemplate {
  key: string;
  name: string;
  description: string;
  fields: FieldDoc[];
  naturalKey: string[];
  timeField?: string;
}

export const FIELD_TYPE_LABELS: Readonly<Record<SemanticFieldType, string>> = {
  timestamp: 'Timestamp',
  date: 'Date',
  money: 'Money',
  quantity: 'Quantity',
  integer: 'Whole number',
  decimal: 'Decimal',
  text: 'Text',
  category: 'Category',
  boolean: 'Yes or no',
  reference: 'Reference',
  location: 'Location',
  attachment: 'Attachment',
};

export const FIELD_TYPE_OPTIONS = SEMANTIC_FIELD_TYPES.map((t) => ({
  value: t,
  label: FIELD_TYPE_LABELS[t],
}));

/** Field types a time field may have. */
export const TIME_FIELD_TYPES: readonly string[] = ['date', 'timestamp'];

/** The member each type owns; every other type must not carry it. */
const TYPE_MEMBERS = {
  referenceTo: 'reference',
  currency: 'money',
  unit: 'quantity',
  options: 'category',
} as const;

/** The document's fields, or none when the JSON tab left something else there. */
export function fieldsOf(doc: Partial<EntityTypeDoc>): FieldDoc[] {
  return Array.isArray(doc.fields) ? doc.fields : [];
}

function naturalKeyOf(doc: Partial<EntityTypeDoc>): string[] {
  return Array.isArray(doc.naturalKey) ? doc.naturalKey : [];
}

/**
 * A copy of `field` with type `type`, without the options of any other type (a money field turned
 * into text loses its currency), so the schema never sees options the type does not take.
 */
export function withFieldType(field: FieldDoc, type: string): FieldDoc {
  let next: FieldDoc = { ...field, type };
  for (const [member, owner] of Object.entries(TYPE_MEMBERS)) {
    if (owner !== type) next = withOptional(next, member, undefined);
  }
  return next;
}

/** A new field whose key is not yet used in `fields`. */
export function newField(fields: readonly FieldDoc[]): FieldDoc {
  const used = new Set(fields.map((f) => f.key));
  let n = fields.length + 1;
  while (used.has(`field_${n}`)) n += 1;
  return { key: `field_${n}`, name: `Field ${n}`, type: 'text' };
}

/** Sets a field's type; a time field that stops being a date or timestamp is unset. */
export function setFieldType(doc: EntityTypeDoc, index: number, type: string): EntityTypeDoc {
  const fields = fieldsOf(doc);
  const field = fields[index];
  if (!field) return doc;
  let next: EntityTypeDoc = {
    ...doc,
    fields: replaceItem(fields, index, withFieldType(field, type)),
  };
  if (doc.timeField === field.key && !TIME_FIELD_TYPES.includes(type))
    next = withOptional(next, 'timeField', undefined);
  return next;
}

/** Replaces a field; a changed key is followed by the natural key and the time field. */
export function updateField(doc: EntityTypeDoc, index: number, field: FieldDoc): EntityTypeDoc {
  const fields = fieldsOf(doc);
  const before = fields[index];
  if (!before) return doc;
  const next: EntityTypeDoc = { ...doc, fields: replaceItem(fields, index, field) };
  if (before.key === field.key) return next;
  next.naturalKey = naturalKeyOf(doc).map((k) => (k === before.key ? field.key : k));
  if (doc.timeField === before.key) next.timeField = field.key;
  return next;
}

export function addField(doc: EntityTypeDoc): EntityTypeDoc {
  const fields = fieldsOf(doc);
  return { ...doc, fields: [...fields, newField(fields)] };
}

/** Removes a field and any natural key or time field reference to it. */
export function deleteField(doc: EntityTypeDoc, index: number): EntityTypeDoc {
  const fields = fieldsOf(doc);
  const field = fields[index];
  if (!field) return doc;
  let next: EntityTypeDoc = {
    ...doc,
    fields: removeItem(fields, index),
    naturalKey: naturalKeyOf(doc).filter((k) => k !== field.key),
  };
  if (doc.timeField === field.key) next = withOptional(next, 'timeField', undefined);
  return next;
}

export function moveField(doc: EntityTypeDoc, from: number, to: number): EntityTypeDoc {
  return { ...doc, fields: moveItem(fieldsOf(doc), from, to) };
}

/** Adds or removes a field key from the natural key, keeping the order of the field list. */
export function toggleNaturalKey(doc: EntityTypeDoc, key: string, on: boolean): EntityTypeDoc {
  const current = new Set(naturalKeyOf(doc));
  if (on) current.add(key);
  else current.delete(key);
  const ordered = fieldsOf(doc)
    .map((f) => f.key)
    .filter((k) => current.has(k));
  // Keys the field list no longer has stay at the end, for the server to name.
  const stale = naturalKeyOf(doc).filter((k) => current.has(k) && !ordered.includes(k));
  return { ...doc, naturalKey: [...ordered, ...stale] };
}

/** The fields a time field may name. */
export function timeFieldCandidates(fields: readonly FieldDoc[]): FieldDoc[] {
  return fields.filter((f) => TIME_FIELD_TYPES.includes(f.type));
}

/**
 * Starts the document from an archetype (create only): its fields, natural key and time field
 * replace the current ones; the key, name and description are filled only where empty.
 */
export function applyArchetype(doc: EntityTypeDoc, archetype: ArchetypeTemplate): EntityTypeDoc {
  let next: EntityTypeDoc = {
    ...doc,
    key: doc.key || archetype.key,
    name: doc.name || archetype.name,
    archetype: archetype.key,
    fields: archetype.fields.map((f) => ({ ...f })),
    naturalKey: [...archetype.naturalKey],
  };
  next = withOptional(next, 'description', doc.description || archetype.description);
  next = withOptional(next, 'timeField', archetype.timeField);
  return next;
}

/** A category field's options, or none when both lists are empty. */
export function withCategoryOptions(field: FieldDoc, options: CategoryOptionsDoc): FieldDoc {
  const values = options.values ?? [];
  const synonyms = options.synonyms ?? {};
  const empty = values.length === 0 && Object.keys(synonyms).length === 0;
  return withOptional(field, 'options', empty ? undefined : { ...options, values, synonyms });
}

/** Parses `from = to` lines into a synonym map; lines without `=` or with an empty side are skipped. */
export function parseSynonyms(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at < 0) continue;
    const from = line.slice(0, at).trim();
    const to = line.slice(at + 1).trim();
    if (from && to) out[from] = to;
  }
  return out;
}

export function formatSynonyms(synonyms: Readonly<Record<string, string>> | undefined): string {
  return Object.entries(synonyms ?? {})
    .map(([from, to]) => `${from} = ${to}`)
    .join('\n');
}

/** The empty document a new entity type starts from. */
export const EMPTY_ENTITY_TYPE: EntityTypeDoc = {
  key: '',
  name: '',
  fields: [{ key: 'field_1', name: 'Field 1', type: 'text', required: true }],
  naturalKey: ['field_1'],
};
