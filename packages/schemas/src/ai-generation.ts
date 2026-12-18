import { z } from 'zod';
import {
  dimensionKeySchema,
  displayNameSchema,
  isoCurrencySchema,
  keySchema,
  permissionKeySchema,
} from './common';
import { pageSchema } from './config-objects';
import { archetypeKeySchema, entityTypeSchema } from './entity-type';
import { semanticFieldTypeSchema } from './field';
import { mappingParserSchema } from './mapping-parser';
import {
  aggregationSchema,
  dimensionSchema,
  filterOpSchema,
  MAX_QUERY_LIMIT,
  metricFormatSchema,
  metricSchema,
  timeGrainSchema,
} from './semantic';

/**
 * AI configuration proposals (Spec 06, R6.9 to R6.13; ADR 0006). Two shapes:
 *
 * - The **proposal** (`proposalSchema`) is what the platform stores and the approval queue shows:
 *   each object is a document of an existing configuration schema (`entityTypeSchema`,
 *   `metricSchema`, `dimensionSchema`, `pageSchema`, `mappingParserSchema`), so a proposal is
 *   validated by exactly the schemas a human save passes.
 * - The **wire** form (`proposalWireSchema`) is what the model is asked to return. Strict
 *   schema-constrained output cannot express open maps or values of any type (ADR 0010), so the
 *   wire form writes widget options and category synonyms as lists of entries, `map_value` maps as
 *   lists of pairs, and filter values and filter defaults as JSON text. Unions of objects become
 *   one object with a discriminating field and optional parts, which strict decoding and the
 *   gateway's null handling both treat exactly. `decodeProposalWire` turns the wire form into a
 *   proposal and validates it.
 */

/** What an administrator may ask for (R6.9). `auto` is a dashboard request that may need several kinds. */
export const PROPOSAL_KINDS = [
  'mapping',
  'entity_type',
  'metric',
  'dimension',
  'page',
  'auto',
] as const;
export const proposalKindSchema = z.enum(PROPOSAL_KINDS);
export type ProposalKind = z.infer<typeof proposalKindSchema>;

/** The kinds of object a proposal may contain. */
export const PROPOSAL_OBJECT_KINDS = [
  'entity_type',
  'metric',
  'dimension',
  'page',
  'mapping',
] as const;
export const proposalObjectKindSchema = z.enum(PROPOSAL_OBJECT_KINDS);
export type ProposalObjectKind = z.infer<typeof proposalObjectKindSchema>;

/** The object kinds each request kind may propose; anything else is rejected (R6.12). */
export const PROPOSAL_KIND_OBJECTS: Readonly<Record<ProposalKind, readonly ProposalObjectKind[]>> =
  {
    mapping: ['mapping'],
    entity_type: ['entity_type'],
    metric: ['metric'],
    dimension: ['dimension'],
    page: ['page'],
    auto: ['metric', 'dimension', 'page'],
  };

/**
 * Things a proposal never contains or changes (R6.12, ADR 0006): they stay human actions. Listed
 * so a model output naming one is refused with that reason rather than as an unknown kind.
 */
export const FORBIDDEN_PROPOSAL_KINDS = [
  'permission',
  'role',
  'module',
  'schedule',
  'user',
  'secret',
  'source',
  'tenant',
] as const;

/** Lifecycle of a stored proposal (`ai_generations.status`). */
export const PROPOSAL_STATUSES = ['proposed', 'invalid', 'failed', 'approved', 'rejected'] as const;
export const proposalStatusSchema = z.enum(PROPOSAL_STATUSES);
export type ProposalStatus = z.infer<typeof proposalStatusSchema>;

export const MAX_INSTRUCTION_LENGTH = 4000;
export const MAX_PROPOSAL_OBJECTS = 20;

/** `POST /assistant/proposals` (Spec 06, section 5.3). */
export const generationRequestSchema = z
  .object({
    kind: proposalKindSchema,
    /** Plain language. Optional for a mapping, where the sample records say most of it. */
    instruction: z.string().trim().max(MAX_INSTRUCTION_LENGTH).default(''),
    /** The source whose raw records a mapping proposal maps (R6.18). */
    sourceId: z.uuid().optional(),
    /** The entity type a mapping targets; defaults to the one the source's parser feeds. */
    entityType: keySchema.optional(),
  })
  .superRefine((r, ctx) => {
    if (r.kind === 'mapping' && !r.sourceId)
      ctx.addIssue({
        code: 'custom',
        path: ['sourceId'],
        message: 'a mapping proposal needs the source to map',
      });
    if (r.kind !== 'mapping' && r.sourceId)
      ctx.addIssue({
        code: 'custom',
        path: ['sourceId'],
        message: 'only a mapping proposal takes a source',
      });
    if (r.kind !== 'mapping' && r.entityType)
      ctx.addIssue({
        code: 'custom',
        path: ['entityType'],
        message: 'only a mapping proposal takes a target entity type',
      });
    if (r.kind !== 'mapping' && r.instruction.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['instruction'],
        message: 'describe what the configuration should do',
      });
  });
export type GenerationRequest = z.infer<typeof generationRequestSchema>;

// ---------------------------------------------------------------------------------------------
// The stored proposal (Spec 06, section 5.2)
// ---------------------------------------------------------------------------------------------

export const proposalObjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('entity_type'), document: entityTypeSchema }),
  z.object({ kind: z.literal('metric'), document: metricSchema }),
  z.object({ kind: z.literal('dimension'), document: dimensionSchema }),
  z.object({ kind: z.literal('page'), document: pageSchema }),
  z.object({ kind: z.literal('mapping'), sourceId: z.uuid(), document: mappingParserSchema }),
]);
export type ProposalObject = z.infer<typeof proposalObjectSchema>;

export const proposalSchema = z.object({
  /** Shown to the approver: what the proposal does and why. */
  explanation: z.string().trim().max(MAX_INSTRUCTION_LENGTH),
  objects: z.array(proposalObjectSchema).min(1).max(MAX_PROPOSAL_OBJECTS),
});
export type Proposal = z.infer<typeof proposalSchema>;
export type ProposalInput = z.input<typeof proposalSchema>;

// ---------------------------------------------------------------------------------------------
// The wire form the model returns
// ---------------------------------------------------------------------------------------------

const jsonText = (what: string) =>
  z
    .string()
    .max(20_000)
    .describe(`${what}, written as JSON text: "5", "\\"open\\"", "[\\"a\\",\\"b\\"]"`);

const wireFilterSchema = z.strictObject({
  ref: dimensionKeySchema,
  op: filterOpSchema,
  /** Absent for is_null and is_not_null. */
  valueJson: jsonText('The value to compare with').optional(),
});

const wireFieldSchema = z.strictObject({
  key: keySchema,
  name: displayNameSchema,
  type: semanticFieldTypeSchema,
  required: z.boolean().optional(),
  description: z.string().max(2000).optional(),
  referenceTo: keySchema.optional(),
  currency: isoCurrencySchema.optional(),
  unit: z.string().min(1).max(32).optional(),
  options: z
    .strictObject({
      values: z.array(z.string().min(1)),
      synonyms: z.array(z.strictObject({ synonym: z.string().min(1), value: z.string().min(1) })),
    })
    .optional(),
  sensitive: z.boolean().optional(),
});

export const wireEntityTypeSchema = z.strictObject({
  key: keySchema,
  name: displayNameSchema,
  description: z.string().max(2000).optional(),
  archetype: archetypeKeySchema.optional(),
  fields: z.array(wireFieldSchema).min(1).max(200),
  naturalKey: z.array(keySchema).min(1),
  timeField: keySchema.optional(),
});

/** One object for both metric forms: `formula`, or `entityType` with `aggregation`. */
export const wireMetricSchema = z.strictObject({
  key: keySchema,
  name: displayNameSchema,
  formula: z.string().min(1).max(1000).optional(),
  entityType: keySchema.optional(),
  aggregation: aggregationSchema.optional(),
  field: keySchema.optional(),
  filters: z.array(wireFilterSchema).optional(),
  format: metricFormatSchema.strict().optional(),
});

export const wireDimensionSchema = z.strictObject({
  key: dimensionKeySchema,
  name: displayNameSchema,
  entityType: keySchema,
  field: keySchema,
});

const wireQuerySchema = z.strictObject({
  metrics: z.array(keySchema).optional(),
  dimensions: z.array(dimensionKeySchema).optional(),
  filters: z.array(wireFilterSchema).optional(),
  time: z
    .strictObject({
      field: dimensionKeySchema.optional(),
      from: z.string().min(1).max(40),
      to: z.string().min(1).max(40),
      grain: timeGrainSchema.optional(),
    })
    .optional(),
  orderBy: z
    .array(z.strictObject({ ref: dimensionKeySchema, dir: z.enum(['asc', 'desc']) }))
    .optional(),
  limit: z.number().int().min(1).max(MAX_QUERY_LIMIT).optional(),
});

export const wirePageSchema = z.strictObject({
  key: keySchema,
  title: displayNameSchema.optional(),
  description: z.string().trim().max(500).optional(),
  /** An existing permission key from the context; never a new one (R6.12). */
  permission: permissionKeySchema,
  filters: z
    .array(
      z.strictObject({
        dimension: dimensionKeySchema,
        type: z.enum(['in', 'eq', 'between', 'date_range']),
        label: displayNameSchema,
        defaultJson: jsonText('The default value').optional(),
      }),
    )
    .optional(),
  widgets: z
    .array(
      z.strictObject({
        type: keySchema,
        x: z.number().int().min(0).max(11),
        y: z.number().int().min(0),
        w: z.number().int().min(1).max(12),
        h: z.number().int().min(1).max(48),
        query: wireQuerySchema.optional(),
        /** The widget type's options as entries; each value is JSON text. */
        options: z
          .array(
            z.strictObject({
              key: z.string().min(1).max(64),
              valueJson: jsonText('The option value'),
            }),
          )
          .optional(),
      }),
    )
    .max(100),
});

const TRANSFORM_OPS = [
  'trim',
  'upper',
  'lower',
  'parse_date',
  'parse_number',
  'map_value',
  'default',
  'concat',
  'split',
] as const;

/** One object for every transform step; only the parts its `op` uses are set. */
const wireTransformSchema = z.strictObject({
  op: z.enum(TRANSFORM_OPS),
  /** parse_date */
  format: z.string().min(1).max(64).optional(),
  timezone: z.string().min(1).max(64).optional(),
  /** parse_number */
  decimal: z.enum(['.', ',']).optional(),
  thousands: z.enum([',', '.', ' ', "'", '']).optional(),
  /** map_value: pairs instead of a map, `default` for unmatched values */
  map: z.array(z.strictObject({ from: z.string(), to: z.string() })).optional(),
  default: z.string().optional(),
  caseInsensitive: z.boolean().optional(),
  /** default */
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
  /** concat */
  columns: z.array(z.string().min(1)).optional(),
  separator: z.string().optional(),
  /** split */
  index: z.number().int().min(0).optional(),
});

export const wireMappingSchema = z.strictObject({
  entityType: keySchema,
  skipRows: z.number().int().min(0).optional(),
  columns: z
    .array(
      z.strictObject({
        /** The source column; null for a field fed only by a default or a concat. */
        source: z.string().min(1).nullable(),
        target: keySchema,
        transforms: z.array(wireTransformSchema).optional(),
      }),
    )
    .min(1),
  locale: z
    .strictObject({
      decimal: z.enum(['.', ',']).optional(),
      dateFormat: z.string().min(1).max(64).optional(),
      timezone: z.string().min(1).max(64).optional(),
      currency: isoCurrencySchema.optional(),
    })
    .optional(),
});

/** Where each object kind's document sits in a wire object. */
export const WIRE_DOCUMENT_FIELD = {
  entity_type: 'entityType',
  metric: 'metric',
  dimension: 'dimension',
  page: 'page',
  mapping: 'mapping',
} as const satisfies Record<ProposalObjectKind, string>;

const WIRE_DOCUMENTS = {
  entity_type: wireEntityTypeSchema,
  metric: wireMetricSchema,
  dimension: wireDimensionSchema,
  page: wirePageSchema,
  mapping: wireMappingSchema,
} as const satisfies Record<ProposalObjectKind, z.ZodType>;

/**
 * The schema the model is asked to fill for a request that may propose `kinds`: one object per
 * proposed configuration object, with `kind` and the document of that kind set, the others null.
 */
export function proposalWireSchema(kinds: readonly ProposalObjectKind[] = PROPOSAL_OBJECT_KINDS) {
  const [first, ...rest] = kinds;
  if (!first) throw new Error('a proposal needs at least one object kind');
  const documents: Record<string, z.ZodType> = {};
  for (const kind of kinds) documents[WIRE_DOCUMENT_FIELD[kind]] = WIRE_DOCUMENTS[kind].optional();
  return z.strictObject({
    explanation: z
      .string()
      .max(MAX_INSTRUCTION_LENGTH)
      .describe('What the proposal does and why, for the administrator who reviews it'),
    objects: z
      .array(
        z.strictObject({
          kind: z.enum([first, ...rest]).describe('Which document of this object is set'),
          ...documents,
        }),
      )
      .min(1)
      .max(MAX_PROPOSAL_OBJECTS),
  });
}

/** Every wire part, for JSON Schema generation and fixture tests. */
export const proposalWireAllSchema = proposalWireSchema(PROPOSAL_OBJECT_KINDS);

// ---------------------------------------------------------------------------------------------
// Decoding and validation
// ---------------------------------------------------------------------------------------------

export interface ProposalIssue {
  /** Dotted path in the stored proposal: `objects.0.document.widgets.1.options.title`. */
  path: string;
  message: string;
}

/** A proposal as decoded, valid or not: what an invalid proposal shows the approver. */
export interface DecodedProposal {
  explanation: string;
  objects: Array<{ kind: string; sourceId?: string; document: unknown }>;
}

export interface DecodeOptions {
  /** The object kinds the request may propose (`PROPOSAL_KIND_OBJECTS[kind]`). */
  allowedKinds: readonly ProposalObjectKind[];
  /** The source of a mapping request; the platform sets it, never the model. */
  sourceId?: string | undefined;
}

export interface DecodeResult {
  decoded: DecodedProposal;
  /** Set when there are no issues. */
  proposal: Proposal | null;
  issues: ProposalIssue[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const zodIssues = (error: z.ZodError, prefix: string): ProposalIssue[] =>
  error.issues.map((i) => ({
    path: [prefix, ...i.path.map(String)].filter((p) => p.length > 0).join('.'),
    message: i.message,
  }));

function isForbidden(kind: string): boolean {
  const singular = kind.toLowerCase().replace(/s$/, '');
  return (FORBIDDEN_PROPOSAL_KINDS as readonly string[]).includes(singular);
}

/**
 * The wire output of the model turned into a proposal and validated with the configuration
 * schemas (R6.11, R6.12). Total: it never throws, and returns what it could decode alongside every
 * issue, so an invalid proposal can still be shown and edited. Tenant checks (references to the
 * tenant's entity types, metrics, widget types and permissions) are the caller's.
 */
export function decodeProposalWire(value: unknown, options: DecodeOptions): DecodeResult {
  const issues: ProposalIssue[] = [];
  const decoded: DecodedProposal = { explanation: '', objects: [] };
  if (!isRecord(value)) {
    return { decoded, proposal: null, issues: [{ path: '', message: 'expected an object' }] };
  }
  if (typeof value['explanation'] === 'string') decoded.explanation = value['explanation'];
  else issues.push({ path: 'explanation', message: 'expected a string' });
  for (const key of Object.keys(value)) {
    if (key !== 'explanation' && key !== 'objects')
      issues.push({ path: key, message: `unexpected property ${key}` });
  }
  const objects = value['objects'];
  if (!Array.isArray(objects) || objects.length === 0) {
    issues.push({ path: 'objects', message: 'propose at least one configuration object' });
    return { decoded, proposal: null, issues };
  }
  if (objects.length > MAX_PROPOSAL_OBJECTS)
    issues.push({ path: 'objects', message: `at most ${MAX_PROPOSAL_OBJECTS} objects` });

  for (const [i, raw] of objects.entries()) {
    const at = `objects.${i}`;
    const kind = isRecord(raw) && typeof raw['kind'] === 'string' ? raw['kind'] : '';
    const objectKind = proposalObjectKindSchema.safeParse(kind);
    if (!objectKind.success || !options.allowedKinds.includes(objectKind.data)) {
      decoded.objects.push({ kind, document: isRecord(raw) ? withoutKind(raw) : raw });
      issues.push({
        path: `${at}.kind`,
        message: isForbidden(kind)
          ? `a proposal never creates or changes ${kind} objects: permissions, roles, modules, schedules, users and secrets stay human actions`
          : `${kind || 'an object without a kind'} is not allowed for this request; propose only ${options.allowedKinds.join(', ')}`,
      });
      continue;
    }
    const k = objectKind.data;
    const field = WIRE_DOCUMENT_FIELD[k];
    const document = isRecord(raw) ? raw[field] : undefined;
    const sourceId = k === 'mapping' ? options.sourceId : undefined;
    const rawObject = isRecord(raw) ? raw : {};
    for (const key of Object.keys(rawObject)) {
      if (key === 'kind' || key === field) continue;
      issues.push({
        path: `${at}.${key}`,
        message:
          key === 'sourceId'
            ? 'the platform sets the source of a mapping; leave it out'
            : `only the ${field} document may be set on a ${k} object`,
      });
    }
    issues.push(...forbiddenContent(k, document, `${at}.document`));
    const wire = WIRE_DOCUMENTS[k].safeParse(document);
    if (!wire.success) {
      decoded.objects.push({ kind: k, ...(sourceId ? { sourceId } : {}), document });
      issues.push(...zodIssues(wire.error, `${at}.document`));
      continue;
    }
    const fromWire = decodeDocument(k, wire.data, `${at}.document`);
    issues.push(...fromWire.issues);
    decoded.objects.push({ kind: k, ...(sourceId ? { sourceId } : {}), document: fromWire.value });
    if (k === 'mapping' && !sourceId)
      issues.push({ path: `${at}.sourceId`, message: 'a mapping proposal needs its source' });
  }

  if (issues.length > 0) return { decoded, proposal: null, issues };
  const parsed = proposalSchema.safeParse(decoded);
  if (!parsed.success) return { decoded, proposal: null, issues: zodIssues(parsed.error, '') };
  return { decoded, proposal: parsed.data, issues: [] };
}

/** `PUT /assistant/proposals/:id`: the edited proposal, in the stored form (Spec 06, R6.15). */
export const proposalEditSchema = z.object({ proposal: z.record(z.string(), z.unknown()) });

/**
 * An edited proposal in the stored form validated again (R6.15): the configuration schemas, the
 * object kinds the request may propose and the refusals of R6.12, exactly as a model's output is.
 * A mapping's source is the platform's: an edit may leave it out or repeat it, never change it.
 * Total like `decodeProposalWire`: it returns what it could read alongside every issue.
 */
export function checkProposal(value: unknown, options: DecodeOptions): DecodeResult {
  const issues: ProposalIssue[] = [];
  const decoded: DecodedProposal = { explanation: '', objects: [] };
  if (!isRecord(value)) {
    return { decoded, proposal: null, issues: [{ path: '', message: 'expected an object' }] };
  }
  if (typeof value['explanation'] === 'string') decoded.explanation = value['explanation'];
  else issues.push({ path: 'explanation', message: 'expected a string' });
  for (const key of Object.keys(value)) {
    if (key !== 'explanation' && key !== 'objects')
      issues.push({ path: key, message: `unexpected property ${key}` });
  }
  const objects = value['objects'];
  if (!Array.isArray(objects) || objects.length === 0) {
    issues.push({ path: 'objects', message: 'propose at least one configuration object' });
    return { decoded, proposal: null, issues };
  }
  if (objects.length > MAX_PROPOSAL_OBJECTS)
    issues.push({ path: 'objects', message: `at most ${MAX_PROPOSAL_OBJECTS} objects` });

  for (const [i, raw] of objects.entries()) {
    const at = `objects.${i}`;
    const rawObject = isRecord(raw) ? raw : {};
    const kind = typeof rawObject['kind'] === 'string' ? rawObject['kind'] : '';
    const document = rawObject['document'];
    const objectKind = proposalObjectKindSchema.safeParse(kind);
    if (!objectKind.success || !options.allowedKinds.includes(objectKind.data)) {
      decoded.objects.push({ kind, document });
      issues.push({
        path: `${at}.kind`,
        message: isForbidden(kind)
          ? `a proposal never creates or changes ${kind} objects: permissions, roles, modules, schedules, users and secrets stay human actions`
          : `${kind || 'an object without a kind'} is not allowed for this request; propose only ${options.allowedKinds.join(', ')}`,
      });
      continue;
    }
    const k = objectKind.data;
    const sourceId = k === 'mapping' ? options.sourceId : undefined;
    for (const key of Object.keys(rawObject)) {
      if (key === 'kind' || key === 'document') continue;
      if (key === 'sourceId' && k === 'mapping') {
        if (rawObject['sourceId'] !== options.sourceId)
          issues.push({
            path: `${at}.sourceId`,
            message: 'the source of a mapping proposal cannot change',
          });
        continue;
      }
      issues.push({
        path: `${at}.${key}`,
        message: `only the document may be set on a ${k} object`,
      });
    }
    issues.push(...forbiddenContent(k, document, `${at}.document`));
    if (k === 'mapping' && !sourceId)
      issues.push({ path: `${at}.sourceId`, message: 'a mapping proposal needs its source' });
    const object = { kind: k, ...(sourceId ? { sourceId } : {}), document };
    decoded.objects.push(object);
    const parsed = proposalObjectSchema.safeParse(object);
    if (!parsed.success) issues.push(...zodIssues(parsed.error, at));
  }

  if (issues.length > 0) return { decoded, proposal: null, issues };
  const parsed = proposalSchema.safeParse(decoded);
  if (!parsed.success) return { decoded, proposal: null, issues: zodIssues(parsed.error, '') };
  return { decoded, proposal: parsed.data, issues: [] };
}

function withoutKind(raw: Record<string, unknown>): unknown {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (k !== 'kind') rest[k] = v;
  return rest;
}

/** Properties that would grant or change access, named so the refusal says why (R6.12). */
function forbiddenContent(
  kind: ProposalObjectKind,
  document: unknown,
  at: string,
): ProposalIssue[] {
  if (!isRecord(document)) return [];
  const issues: ProposalIssue[] = [];
  const forbiddenKeys = ['readPermission', 'permissions', 'roles', 'users', 'schedule', 'secrets'];
  for (const key of forbiddenKeys) {
    if (key in document)
      issues.push({
        path: `${at}.${key}`,
        message: `a proposed ${kind} may not set ${key}: permissions, roles, users, schedules and secrets stay human actions`,
      });
  }
  return issues;
}

interface Decoded {
  value: unknown;
  issues: ProposalIssue[];
}

function parseJsonText(text: string, path: string, issues: ProposalIssue[]): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    issues.push({ path, message: 'not valid JSON text' });
    return text;
  }
}

type WireFilter = z.infer<typeof wireFilterSchema>;

function decodeFilters(filters: readonly WireFilter[], at: string, issues: ProposalIssue[]) {
  return filters.map((f, i) => ({
    ref: f.ref,
    op: f.op,
    ...(f.valueJson !== undefined
      ? { value: parseJsonText(f.valueJson, `${at}.${i}.value`, issues) }
      : {}),
  }));
}

function decodeDocument(kind: ProposalObjectKind, wire: unknown, at: string): Decoded {
  const issues: ProposalIssue[] = [];
  switch (kind) {
    case 'entity_type': {
      const w = wire as z.infer<typeof wireEntityTypeSchema>;
      const value = {
        ...w,
        fields: w.fields.map((f) => {
          const { options, ...rest } = f;
          return {
            ...rest,
            ...(options
              ? {
                  options: {
                    values: options.values,
                    synonyms: Object.fromEntries(options.synonyms.map((s) => [s.synonym, s.value])),
                  },
                }
              : {}),
          };
        }),
      };
      return { value, issues };
    }
    case 'metric': {
      const w = wire as z.infer<typeof wireMetricSchema>;
      if (w.formula !== undefined) {
        for (const key of ['entityType', 'aggregation', 'field', 'filters'] as const)
          if (w[key] !== undefined)
            issues.push({ path: `${at}.${key}`, message: 'a formula metric takes no ' + key });
        return {
          value: {
            key: w.key,
            name: w.name,
            formula: w.formula,
            ...(w.format ? { format: w.format } : {}),
          },
          issues,
        };
      }
      if (w.entityType === undefined)
        issues.push({ path: `${at}.entityType`, message: 'set entityType or formula' });
      if (w.aggregation === undefined)
        issues.push({ path: `${at}.aggregation`, message: 'set aggregation or formula' });
      return {
        value: {
          key: w.key,
          name: w.name,
          entityType: w.entityType,
          aggregation: w.aggregation,
          ...(w.field !== undefined ? { field: w.field } : {}),
          ...(w.filters ? { filters: decodeFilters(w.filters, `${at}.filters`, issues) } : {}),
          ...(w.format ? { format: w.format } : {}),
        },
        issues,
      };
    }
    case 'dimension':
      return { value: wire, issues };
    case 'page': {
      const w = wire as z.infer<typeof wirePageSchema>;
      const value = {
        kind: 'page',
        key: w.key,
        ...(w.title !== undefined ? { title: w.title } : {}),
        ...(w.description !== undefined ? { description: w.description } : {}),
        permission: w.permission,
        filters: (w.filters ?? []).map((f, i) => ({
          dimension: f.dimension,
          type: f.type,
          label: f.label,
          ...(f.defaultJson !== undefined
            ? { default: parseJsonText(f.defaultJson, `${at}.filters.${i}.default`, issues) }
            : {}),
        })),
        widgets: w.widgets.map((widget, i) => {
          const options: Record<string, unknown> = {};
          for (const entry of widget.options ?? []) {
            if (entry.key in options)
              issues.push({
                path: `${at}.widgets.${i}.options.${entry.key}`,
                message: 'option set twice',
              });
            options[entry.key] = parseJsonText(
              entry.valueJson,
              `${at}.widgets.${i}.options.${entry.key}`,
              issues,
            );
          }
          const q = widget.query;
          return {
            type: widget.type,
            x: widget.x,
            y: widget.y,
            w: widget.w,
            h: widget.h,
            ...(q
              ? {
                  query: {
                    ...q,
                    filters: decodeFilters(
                      q.filters ?? [],
                      `${at}.widgets.${i}.query.filters`,
                      issues,
                    ),
                  },
                }
              : {}),
            options,
          };
        }),
      };
      return { value, issues };
    }
    case 'mapping': {
      const w = wire as z.infer<typeof wireMappingSchema>;
      const value = {
        kind: 'mapping',
        entityType: w.entityType,
        ...(w.skipRows !== undefined ? { skipRows: w.skipRows } : {}),
        columns: w.columns.map((c, i) => ({
          source: c.source,
          target: c.target,
          transforms: (c.transforms ?? []).map((t, j) =>
            decodeTransform(t, `${at}.columns.${i}.transforms.${j}`, issues),
          ),
        })),
        ...(w.locale ? { locale: w.locale } : {}),
      };
      return { value, issues };
    }
  }
}

type WireTransform = z.infer<typeof wireTransformSchema>;

/** The parts each op takes; any other part set is an issue. */
const TRANSFORM_PARTS: Record<WireTransform['op'], readonly (keyof WireTransform)[]> = {
  trim: [],
  upper: [],
  lower: [],
  parse_date: ['format', 'timezone'],
  parse_number: ['decimal', 'thousands'],
  map_value: ['map', 'default', 'caseInsensitive'],
  default: ['value'],
  concat: ['columns', 'separator'],
  split: ['separator', 'index'],
};

function decodeTransform(t: WireTransform, at: string, issues: ProposalIssue[]): unknown {
  const allowed = TRANSFORM_PARTS[t.op];
  const out: Record<string, unknown> = { op: t.op };
  for (const [key, v] of Object.entries(t)) {
    if (key === 'op' || v === undefined) continue;
    if (!(allowed as readonly string[]).includes(key)) {
      issues.push({ path: `${at}.${key}`, message: `${t.op} takes no ${key}` });
      continue;
    }
    out[key] =
      key === 'map' && Array.isArray(v)
        ? Object.fromEntries(t.map?.map((p) => [p.from, p.to]) ?? [])
        : v;
  }
  return out;
}
