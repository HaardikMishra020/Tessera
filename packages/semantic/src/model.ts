import { parseFormula, type FormulaNode } from './formula';

/**
 * The tenant's semantic model as plain data (Spec 01, R1.25). Tables that persist these
 * definitions arrive in later tasks; the compiler only ever sees the built, indexed model.
 */

export type SemanticFieldType =
  | 'timestamp'
  | 'date'
  | 'money'
  | 'quantity'
  | 'integer'
  | 'decimal'
  | 'text'
  | 'category'
  | 'boolean'
  | 'reference'
  | 'location'
  | 'attachment';

/** Field types whose values are numbers once unwrapped from their JSON representation. */
export const NUMERIC_FIELD_TYPES: ReadonlySet<SemanticFieldType> = new Set([
  'money',
  'quantity',
  'integer',
  'decimal',
]);

/** Field types with a total order a range filter can use. */
export const ORDERED_FIELD_TYPES: ReadonlySet<SemanticFieldType> = new Set([
  ...NUMERIC_FIELD_TYPES,
  'date',
  'timestamp',
]);

/** Field types that cannot be grouped on or compared: structured objects and blobs. */
export const NON_SCALAR_FIELD_TYPES: ReadonlySet<SemanticFieldType> = new Set([
  'location',
  'attachment',
]);

export interface FieldDef {
  key: string;
  name: string;
  type: SemanticFieldType;
  /** Entity type key the field points at. Required when `type` is 'reference'. */
  referenceTo?: string;
  /** ISO 4217 code when every value of a money field shares one currency. */
  currency?: string;
  /** Unit label when every value of a quantity field shares one unit. */
  unit?: string;
}

export interface EntityTypeDef {
  /** Stored id; the compiler parameterises it in the entity type predicate. */
  id: string;
  key: string;
  name: string;
  fields: FieldDef[];
  /** Default time field for `query.time` when no time dimension is named. */
  timeField?: string;
  /** Permission key a caller needs to read records of this type (checked by the caller). */
  readPermission?: string;
}

export interface DimensionDef {
  key: string;
  name: string;
  entityType: string;
  /** Field the dimension groups on. Only field-backed dimensions exist in this increment. */
  field: string;
}

export type Aggregation = 'sum' | 'count' | 'count_distinct' | 'avg' | 'min' | 'max';

export interface MetricFormat {
  kind: 'number' | 'money' | 'percent';
  currency?: string;
  decimals?: number;
}

export type FilterOp =
  | 'eq'
  | 'neq'
  | 'in'
  | 'between'
  | 'contains'
  | 'is_null'
  | 'is_not_null'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';

export interface Filter {
  /** Dimension key, or metric key for post-aggregation filters. */
  ref: string;
  op: FilterOp;
  value?: unknown;
}

export interface AggregateMetricDef {
  key: string;
  name: string;
  entityType: string;
  aggregation: Aggregation;
  /** Required except for 'count'. */
  field?: string;
  /** Dimension filters applied to this metric only (FILTER (WHERE ...)). */
  filters?: Filter[];
  format?: MetricFormat;
}

export interface FormulaMetricDef {
  key: string;
  name: string;
  /** Arithmetic over aggregate metric keys: `+ - * /`, parentheses, numeric literals. */
  formula: string;
  format?: MetricFormat;
}

export type MetricDef = AggregateMetricDef | FormulaMetricDef;

export function isFormulaMetric(metric: MetricDef): metric is FormulaMetricDef {
  return 'formula' in metric;
}

export interface RelationDef {
  fromEntity: string;
  /** Reference field on `fromEntity` holding the target record id. */
  field: string;
  toEntity: string;
}

export interface SemanticModelDefinition {
  entityTypes: EntityTypeDef[];
  dimensions: DimensionDef[];
  metrics: MetricDef[];
  relations: RelationDef[];
}

export type SemanticModelErrorCode =
  | 'duplicate_key'
  | 'unknown_entity_type'
  | 'unknown_field'
  | 'invalid_field'
  | 'invalid_dimension'
  | 'invalid_metric'
  | 'invalid_relation'
  | 'invalid_formula';

export class SemanticModelError extends Error {
  readonly code: SemanticModelErrorCode;
  constructor(code: SemanticModelErrorCode, message: string) {
    super(message);
    this.name = 'SemanticModelError';
    this.code = code;
  }
}

/** A dimension with its resolved entity type and field. */
export interface ResolvedDimension {
  def: DimensionDef;
  entityType: EntityTypeDef;
  field: FieldDef;
}

/** An aggregate metric with its resolved entity type and (optional) field. */
export interface ResolvedAggregateMetric {
  kind: 'aggregate';
  def: AggregateMetricDef;
  entityType: EntityTypeDef;
  field: FieldDef | undefined;
}

export interface ResolvedFormulaMetric {
  kind: 'formula';
  def: FormulaMetricDef;
  /** Aggregate metric keys the formula references, in order of first appearance. */
  references: string[];
}

export type ResolvedMetric = ResolvedAggregateMetric | ResolvedFormulaMetric;

export interface ResolvedRelation {
  def: RelationDef;
  from: EntityTypeDef;
  field: FieldDef;
  to: EntityTypeDef;
}

/** The indexed model the planner works from. Build it with {@link buildModel}. */
export interface SemanticModel {
  readonly definition: SemanticModelDefinition;
  readonly entityTypesByKey: ReadonlyMap<string, EntityTypeDef>;
  readonly dimensionsByKey: ReadonlyMap<string, ResolvedDimension>;
  readonly metricsByKey: ReadonlyMap<string, ResolvedMetric>;
  /** Relations keyed `${fromEntity}.${field}`. */
  readonly relationsByFromField: ReadonlyMap<string, ResolvedRelation>;
}

const VALID_TYPES: ReadonlySet<string> = new Set<SemanticFieldType>([
  'timestamp',
  'date',
  'money',
  'quantity',
  'integer',
  'decimal',
  'text',
  'category',
  'boolean',
  'reference',
  'location',
  'attachment',
]);

function fieldOf(entityType: EntityTypeDef, key: string, context: string): FieldDef {
  const field = entityType.fields.find((f) => f.key === key);
  if (!field) {
    throw new SemanticModelError(
      'unknown_field',
      `${context}: entity type "${entityType.key}" has no field "${key}"`,
    );
  }
  return field;
}

function assertUnique(keys: string[], what: string): void {
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key))
      throw new SemanticModelError('duplicate_key', `duplicate ${what} key "${key}"`);
    seen.add(key);
  }
}

/**
 * Index a model definition and reject dangling references so the planner can assume every
 * key it meets resolves. Pure; throws {@link SemanticModelError}.
 */
export function buildModel(definition: SemanticModelDefinition): SemanticModel {
  assertUnique(
    definition.entityTypes.map((e) => e.key),
    'entity type',
  );
  const entityTypesByKey = new Map<string, EntityTypeDef>();
  for (const entityType of definition.entityTypes) {
    assertUnique(
      entityType.fields.map((f) => f.key),
      `field of "${entityType.key}"`,
    );
    for (const field of entityType.fields) {
      if (!VALID_TYPES.has(field.type)) {
        throw new SemanticModelError(
          'invalid_field',
          `field "${entityType.key}.${field.key}" has unknown type "${String(field.type)}"`,
        );
      }
      if (field.type === 'reference' && !field.referenceTo) {
        throw new SemanticModelError(
          'invalid_field',
          `reference field "${entityType.key}.${field.key}" must name referenceTo`,
        );
      }
    }
    entityTypesByKey.set(entityType.key, entityType);
  }
  for (const entityType of definition.entityTypes) {
    for (const field of entityType.fields) {
      if (field.referenceTo && !entityTypesByKey.has(field.referenceTo)) {
        throw new SemanticModelError(
          'unknown_entity_type',
          `reference field "${entityType.key}.${field.key}" points at unknown entity type "${field.referenceTo}"`,
        );
      }
    }
    if (entityType.timeField) {
      const field = fieldOf(entityType, entityType.timeField, `timeField of "${entityType.key}"`);
      if (field.type !== 'timestamp' && field.type !== 'date') {
        throw new SemanticModelError(
          'invalid_field',
          `timeField "${entityType.key}.${field.key}" must be a timestamp or date, got ${field.type}`,
        );
      }
    }
  }

  const entityTypeOf = (key: string, context: string): EntityTypeDef => {
    const entityType = entityTypesByKey.get(key);
    if (!entityType) {
      throw new SemanticModelError(
        'unknown_entity_type',
        `${context}: unknown entity type "${key}"`,
      );
    }
    return entityType;
  };

  assertUnique(
    definition.dimensions.map((d) => d.key),
    'dimension',
  );
  const dimensionsByKey = new Map<string, ResolvedDimension>();
  for (const def of definition.dimensions) {
    const context = `dimension "${def.key}"`;
    const entityType = entityTypeOf(def.entityType, context);
    const field = fieldOf(entityType, def.field, context);
    if (NON_SCALAR_FIELD_TYPES.has(field.type)) {
      throw new SemanticModelError(
        'invalid_dimension',
        `${context}: fields of type ${field.type} cannot be grouped on`,
      );
    }
    dimensionsByKey.set(def.key, { def, entityType, field });
  }

  assertUnique(
    definition.metrics.map((m) => m.key),
    'metric',
  );
  const metricsByKey = new Map<string, ResolvedMetric>();
  for (const def of definition.metrics) {
    if (isFormulaMetric(def)) continue;
    const context = `metric "${def.key}"`;
    const entityType = entityTypeOf(def.entityType, context);
    let field: FieldDef | undefined;
    if (def.field !== undefined) {
      field = fieldOf(entityType, def.field, context);
    } else if (def.aggregation !== 'count') {
      throw new SemanticModelError(
        'invalid_metric',
        `${context}: ${def.aggregation} needs a field`,
      );
    }
    if (field) {
      if (
        (def.aggregation === 'sum' || def.aggregation === 'avg') &&
        !NUMERIC_FIELD_TYPES.has(field.type)
      ) {
        throw new SemanticModelError(
          'invalid_metric',
          `${context}: ${def.aggregation} needs a numeric field, "${field.key}" is ${field.type}`,
        );
      }
      if (
        (def.aggregation === 'min' || def.aggregation === 'max') &&
        !ORDERED_FIELD_TYPES.has(field.type)
      ) {
        throw new SemanticModelError(
          'invalid_metric',
          `${context}: ${def.aggregation} needs an ordered field, "${field.key}" is ${field.type}`,
        );
      }
      if (NON_SCALAR_FIELD_TYPES.has(field.type)) {
        throw new SemanticModelError(
          'invalid_metric',
          `${context}: fields of type ${field.type} cannot be aggregated`,
        );
      }
    }
    for (const filter of def.filters ?? []) {
      const dimension = dimensionsByKey.get(filter.ref);
      if (!dimension) {
        throw new SemanticModelError(
          'invalid_metric',
          `${context}: filter refers to unknown dimension "${filter.ref}"`,
        );
      }
      if (dimension.entityType.key !== entityType.key) {
        throw new SemanticModelError(
          'invalid_metric',
          `${context}: filter dimension "${filter.ref}" belongs to "${dimension.entityType.key}", not "${entityType.key}"`,
        );
      }
    }
    metricsByKey.set(def.key, { kind: 'aggregate', def, entityType, field });
  }
  for (const def of definition.metrics) {
    if (!isFormulaMetric(def)) continue;
    const context = `metric "${def.key}"`;
    const references = formulaReferences(def.formula, context);
    for (const ref of references) {
      const target = metricsByKey.get(ref);
      if (!target || target.kind !== 'aggregate') {
        throw new SemanticModelError(
          'invalid_formula',
          `${context}: formula refers to "${ref}", which is not an aggregate metric`,
        );
      }
    }
    metricsByKey.set(def.key, { kind: 'formula', def, references });
  }

  const relationsByFromField = new Map<string, ResolvedRelation>();
  for (const def of definition.relations) {
    const context = `relation ${def.fromEntity}.${def.field} -> ${def.toEntity}`;
    const from = entityTypeOf(def.fromEntity, context);
    const to = entityTypeOf(def.toEntity, context);
    const field = fieldOf(from, def.field, context);
    if (field.type !== 'reference') {
      throw new SemanticModelError(
        'invalid_relation',
        `${context}: "${field.key}" is not a reference field`,
      );
    }
    if (field.referenceTo !== to.key) {
      throw new SemanticModelError(
        'invalid_relation',
        `${context}: "${field.key}" references "${field.referenceTo ?? ''}", not "${to.key}"`,
      );
    }
    const key = `${from.key}.${field.key}`;
    if (relationsByFromField.has(key)) {
      throw new SemanticModelError('duplicate_key', `duplicate relation on ${key}`);
    }
    relationsByFromField.set(key, { def, from, field, to });
  }

  return { definition, entityTypesByKey, dimensionsByKey, metricsByKey, relationsByFromField };
}

function formulaReferences(formula: string, context: string): string[] {
  let ast: FormulaNode;
  try {
    ast = parseFormula(formula);
  } catch (e) {
    throw new SemanticModelError('invalid_formula', `${context}: ${(e as Error).message}`);
  }
  const refs: string[] = [];
  const walk = (node: FormulaNode): void => {
    switch (node.kind) {
      case 'ref':
        if (!refs.includes(node.key)) refs.push(node.key);
        return;
      case 'number':
        return;
      case 'neg':
        walk(node.operand);
        return;
      case 'binary':
        walk(node.left);
        walk(node.right);
    }
  };
  walk(ast);
  if (refs.length === 0) {
    throw new SemanticModelError('invalid_formula', `${context}: formula references no metric`);
  }
  return refs;
}
