/**
 * Semantic queries (Spec 01, section 5.2) and the planner that validates one against a model
 * and the caller's permissions, producing a {@link QueryPlan}.
 */
import {
  NON_SCALAR_FIELD_TYPES,
  ORDERED_FIELD_TYPES,
  type EntityTypeDef,
  type FieldDef,
  type Filter,
  type FilterOp,
  type ResolvedAggregateMetric,
  type ResolvedDimension,
  type SemanticFieldType,
  type SemanticModel,
} from './model';
import type {
  ColumnMeta,
  CurrencyOptions,
  PlanAggregateMetric,
  PlanCurrency,
  PlanDimension,
  PlanFieldFilter,
  PlanFieldRef,
  PlanJoin,
  PlanMetric,
  PlanMetricFilter,
  PlanSource,
  PlanTime,
  QueryPlan,
} from './plan';
import { parseFormula } from './formula';
import type { TimeGrain } from './plan';

export type { TimeGrain } from './plan';

export const TIME_GRAINS: readonly TimeGrain[] = ['day', 'week', 'month', 'quarter', 'year'];

export interface SemanticQuery {
  metrics: string[];
  dimensions: string[];
  filters: Filter[];
  time?: {
    /** Key of a timestamp or date dimension. Defaults to the root entity type's timeField. */
    field?: string;
    /** Inclusive lower bound, ISO 8601. */
    from: string;
    /** Exclusive upper bound, ISO 8601. */
    to: string;
    grain?: TimeGrain;
  };
  orderBy?: { ref: string; dir: 'asc' | 'desc' }[];
  limit?: number;
}

export const DEFAULT_LIMIT = 1000;
export const MAX_LIMIT = 10000;

/** Column key under which the truncated time bucket is returned. */
export const TIME_COLUMN_KEY = 'time';

export type SemanticQueryErrorCode =
  | 'empty_query'
  | 'unknown_metric'
  | 'unknown_dimension'
  | 'unknown_time_field'
  | 'invalid_time_field'
  | 'invalid_time_range'
  | 'invalid_time_grain'
  | 'mixed_entity_types'
  | 'unreachable_entity_type'
  | 'invalid_operator'
  | 'invalid_filter_value'
  | 'invalid_order_by'
  | 'invalid_limit'
  | 'ambiguous_currency'
  | 'forbidden';

export class SemanticQueryError extends Error {
  readonly code: SemanticQueryErrorCode;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  constructor(code: SemanticQueryErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'SemanticQueryError';
    this.code = code;
    this.details = details;
  }
}

export interface PlanOptions {
  /**
   * Permission check for every entity type the query reads (root and joined). Receives the
   * entity type's key and definition, whose `readPermission` names the key to require.
   */
  canRead?: (entityKey: string, entityType: EntityTypeDef) => boolean;
  /**
   * The tenant's reporting currency and published rate table (R2.22). With both, money metrics
   * are converted into the reporting currency; otherwise they are split by currency.
   */
  currency?: CurrencyOptions;
}

/** Key of the implicit currency dimension of a split result, unless a requested column has it. */
export const CURRENCY_COLUMN_KEY = 'currency';

/** Aggregations whose result is an amount in the field's currency; count and count_distinct are not. */
const MONEY_AGGREGATIONS: ReadonlySet<string> = new Set(['sum', 'avg', 'min', 'max']);

function isMoneyAggregate(metric: ResolvedAggregateMetric): boolean {
  return MONEY_AGGREGATIONS.has(metric.def.aggregation) && metric.field?.type === 'money';
}

const ROOT_ALIAS = 'r';

const FILTER_OPS: ReadonlySet<string> = new Set<FilterOp>([
  'eq',
  'neq',
  'in',
  'between',
  'contains',
  'is_null',
  'is_not_null',
  'gt',
  'gte',
  'lt',
  'lte',
]);

function fail(
  code: SemanticQueryErrorCode,
  message: string,
  details?: Record<string, unknown>,
): never {
  throw new SemanticQueryError(code, message, details);
}

function isIsoDateTime(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

/** Check that `op` and `value` make sense for a field of `type`; throws otherwise. */
export function checkFilter(
  ref: string,
  type: SemanticFieldType,
  op: FilterOp,
  value: unknown,
): void {
  if (!FILTER_OPS.has(op))
    fail('invalid_operator', `filter on "${ref}": unknown operator "${String(op)}"`);
  if (NON_SCALAR_FIELD_TYPES.has(type) && op !== 'is_null' && op !== 'is_not_null') {
    fail(
      'invalid_operator',
      `filter on "${ref}": fields of type ${type} only support is_null / is_not_null`,
    );
  }
  switch (op) {
    case 'is_null':
    case 'is_not_null':
      return;
    case 'eq':
    case 'neq':
      if (value === undefined || value === null) {
        fail(
          'invalid_filter_value',
          `filter on "${ref}": ${op} needs a value; use is_null for nulls`,
        );
      }
      return;
    case 'in':
      if (!Array.isArray(value) || value.length === 0) {
        fail('invalid_filter_value', `filter on "${ref}": in needs a non-empty array`);
      }
      return;
    case 'between':
      if (!ORDERED_FIELD_TYPES.has(type)) {
        fail('invalid_operator', `filter on "${ref}": between is not defined for ${type}`);
      }
      if (!Array.isArray(value) || value.length !== 2) {
        fail('invalid_filter_value', `filter on "${ref}": between needs [low, high]`);
      }
      return;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      if (!ORDERED_FIELD_TYPES.has(type)) {
        fail('invalid_operator', `filter on "${ref}": ${op} is not defined for ${type}`);
      }
      if (value === undefined || value === null)
        fail('invalid_filter_value', `filter on "${ref}": ${op} needs a value`);
      return;
    case 'contains':
      if (type !== 'text' && type !== 'category') {
        fail(
          'invalid_operator',
          `filter on "${ref}": contains is only defined for text and category`,
        );
      }
      if (typeof value !== 'string')
        fail('invalid_filter_value', `filter on "${ref}": contains needs a string`);
      return;
  }
}

function metricColumnType(metric: ResolvedAggregateMetric): SemanticFieldType {
  const { aggregation } = metric.def;
  if (aggregation === 'count' || aggregation === 'count_distinct') return 'integer';
  const fieldType = metric.field?.type ?? 'decimal';
  if (aggregation === 'avg' && fieldType === 'integer') return 'decimal';
  return fieldType;
}

function metricColumn(
  key: string,
  type: SemanticFieldType,
  metric: ResolvedAggregateMetric | undefined,
  format: ColumnMeta['format'],
): ColumnMeta {
  const column: ColumnMeta = { key, kind: 'metric', type };
  if (format) column.format = format;
  const currency = format?.currency ?? metric?.field?.currency;
  if (currency) column.currency = currency;
  if (metric?.field?.unit) column.unit = metric.field.unit;
  return column;
}

/**
 * Validate `query` against `model` and resolve it into a plan. Pure; throws
 * {@link SemanticQueryError} on the first problem found.
 */
export function planQuery(
  query: SemanticQuery,
  model: SemanticModel,
  options: PlanOptions = {},
): QueryPlan {
  if (query.metrics.length === 0 && query.dimensions.length === 0) {
    fail('empty_query', 'a query needs at least one metric or dimension');
  }

  // Resolve metrics; every aggregate metric (directly requested or via a formula) must share one entity type.
  const aggregateByKey = new Map<string, { metric: ResolvedAggregateMetric; selected: boolean }>();
  const formulas: { key: string; formula: string }[] = [];
  const metricOrder: string[] = [];
  for (const key of query.metrics) {
    const resolved = model.metricsByKey.get(key);
    if (!resolved) fail('unknown_metric', `unknown metric "${key}"`, { key });
    if (metricOrder.includes(key)) continue;
    metricOrder.push(key);
    if (resolved.kind === 'aggregate') {
      aggregateByKey.set(key, { metric: resolved, selected: true });
    } else {
      formulas.push({ key, formula: resolved.def.formula });
      for (const ref of resolved.references) {
        const target = model.metricsByKey.get(ref);
        if (!target || target.kind !== 'aggregate')
          fail('unknown_metric', `formula "${key}" refers to unknown metric "${ref}"`);
        if (!aggregateByKey.has(ref)) aggregateByKey.set(ref, { metric: target, selected: false });
      }
    }
  }

  let rootEntity: EntityTypeDef | undefined;
  for (const { metric } of aggregateByKey.values()) {
    if (!rootEntity) rootEntity = metric.entityType;
    else if (rootEntity.key !== metric.entityType.key) {
      fail(
        'mixed_entity_types',
        `metrics span entity types "${rootEntity.key}" and "${metric.entityType.key}"; a query aggregates one entity type`,
      );
    }
  }

  // Resolve dimensions. Without metrics the first dimension's entity type is the root.
  const dimensions: ResolvedDimension[] = [];
  for (const key of query.dimensions) {
    const resolved = model.dimensionsByKey.get(key);
    if (!resolved) fail('unknown_dimension', `unknown dimension "${key}"`, { key });
    if (!dimensions.some((d) => d.def.key === key)) dimensions.push(resolved);
  }
  if (!rootEntity) rootEntity = dimensions[0]?.entityType;
  if (!rootEntity) fail('empty_query', 'a query needs at least one metric or dimension');
  const root: PlanSource = { alias: ROOT_ALIAS, entityType: rootEntity };

  // Joins: a dimension on another entity type must be one reference hop from the root.
  const joins: PlanJoin[] = [];
  const sourceFor = (entityType: EntityTypeDef, what: string): PlanSource => {
    if (entityType.key === root.entityType.key) return root;
    const existing = joins.find((j) => j.source.entityType.key === entityType.key);
    if (existing) return existing.source;
    const relations = [...model.relationsByFromField.values()].filter(
      (rel) => rel.from.key === root.entityType.key && rel.to.key === entityType.key,
    );
    const relation = relations[0];
    if (!relation) {
      fail(
        'unreachable_entity_type',
        `${what} is on entity type "${entityType.key}", which no relation reaches from "${root.entityType.key}" in one hop`,
      );
    }
    if (relations.length > 1) {
      fail(
        'unreachable_entity_type',
        `${what}: more than one relation leads from "${root.entityType.key}" to "${entityType.key}"; ambiguous`,
      );
    }
    const source: PlanSource = { alias: `${ROOT_ALIAS}${joins.length + 1}`, entityType };
    joins.push({ source, viaField: relation.field });
    return source;
  };
  const fieldRef = (dimension: ResolvedDimension, what: string): PlanFieldRef => ({
    source: sourceFor(dimension.entityType, what),
    field: dimension.field,
  });

  const planDimensions: PlanDimension[] = dimensions.map((d) => ({
    key: d.def.key,
    ref: fieldRef(d, `dimension "${d.def.key}"`),
  }));

  // Time.
  let time: PlanTime | undefined;
  if (query.time) {
    let ref: PlanFieldRef;
    if (query.time.field !== undefined) {
      const dimension = model.dimensionsByKey.get(query.time.field);
      if (!dimension)
        fail('unknown_time_field', `time.field "${query.time.field}" is not a dimension`);
      if (dimension.field.type !== 'timestamp' && dimension.field.type !== 'date') {
        fail(
          'invalid_time_field',
          `time.field "${query.time.field}" is ${dimension.field.type}, not a timestamp or date`,
        );
      }
      ref = fieldRef(dimension, `time.field "${query.time.field}"`);
    } else {
      const timeField = root.entityType.timeField;
      const field = timeField ? root.entityType.fields.find((f) => f.key === timeField) : undefined;
      if (!field) {
        fail(
          'unknown_time_field',
          `entity type "${root.entityType.key}" has no default time field; set time.field`,
        );
      }
      ref = { source: root, field };
    }
    if (!isIsoDateTime(query.time.from) || !isIsoDateTime(query.time.to)) {
      fail('invalid_time_range', 'time.from and time.to must be ISO 8601 dates or timestamps');
    }
    if (Date.parse(query.time.from) >= Date.parse(query.time.to)) {
      fail('invalid_time_range', 'time.from must be before time.to');
    }
    if (query.time.grain !== undefined && !TIME_GRAINS.includes(query.time.grain)) {
      fail('invalid_time_grain', `unknown time grain "${String(query.time.grain)}"`);
    }
    time = { ref, from: query.time.from, to: query.time.to, grain: query.time.grain };
  }

  // Metric-level filters and the aggregate metric plans.
  const fieldFilter = (
    filter: Filter,
    dimension: ResolvedDimension,
    what: string,
  ): PlanFieldFilter => {
    checkFilter(filter.ref, dimension.field.type, filter.op, filter.value);
    return { ref: fieldRef(dimension, what), op: filter.op, value: filter.value };
  };
  const metrics: PlanMetric[] = [];
  const planAggregate = (
    key: string,
    entry: { metric: ResolvedAggregateMetric; selected: boolean },
  ): PlanAggregateMetric => ({
    kind: 'aggregate',
    key,
    metric: entry.metric,
    ref: entry.metric.field ? { source: root, field: entry.metric.field } : undefined,
    filters: (entry.metric.def.filters ?? []).map((f) => {
      const dimension = model.dimensionsByKey.get(f.ref);
      if (!dimension)
        fail('unknown_dimension', `metric "${key}" filters on unknown dimension "${f.ref}"`);
      return fieldFilter(f, dimension, `metric "${key}" filter "${f.ref}"`);
    }),
    selected: entry.selected,
    money: false,
  });
  for (const [key, entry] of aggregateByKey) metrics.push(planAggregate(key, entry));
  for (const { key, formula } of formulas)
    metrics.push({ kind: 'formula', key, ast: parseFormula(formula) });

  // Query filters: dimension refs before aggregation, metric refs after.
  const where: PlanFieldFilter[] = [];
  const having: PlanMetricFilter[] = [];
  for (const filter of query.filters) {
    const dimension = model.dimensionsByKey.get(filter.ref);
    if (dimension) {
      where.push(fieldFilter(filter, dimension, `filter "${filter.ref}"`));
      continue;
    }
    const metric = model.metricsByKey.get(filter.ref);
    if (!metric)
      fail(
        'unknown_dimension',
        `filter refers to "${filter.ref}", which is neither a dimension nor a metric`,
      );
    if (!metricOrder.includes(filter.ref)) {
      fail(
        'invalid_filter_value',
        `filter on metric "${filter.ref}" needs that metric in query.metrics`,
      );
    }
    const type: SemanticFieldType =
      metric.kind === 'aggregate' ? metricColumnType(metric) : 'decimal';
    if (filter.op === 'contains' || filter.op === 'is_null' || filter.op === 'is_not_null') {
      fail(
        'invalid_operator',
        `filter on metric "${filter.ref}": ${filter.op} is not defined for metrics`,
      );
    }
    checkFilter(filter.ref, type, filter.op, filter.value);
    having.push({ metricKey: filter.ref, op: filter.op, value: filter.value });
  }

  // Permissions on every entity type read.
  if (options.canRead) {
    for (const source of [root, ...joins.map((j) => j.source)]) {
      if (!options.canRead(source.entityType.key, source.entityType)) {
        fail('forbidden', `not allowed to read entity type "${source.entityType.key}"`, {
          entityType: source.entityType.key,
          permission: source.entityType.readPermission,
        });
      }
    }
  }

  // Output columns: dimensions, time bucket, the implicit currency of a split, requested metrics.
  const columns: ColumnMeta[] = planDimensions.map((d) => {
    const column: ColumnMeta = { key: d.key, kind: 'dimension', type: d.ref.field.type };
    if (d.ref.field.currency) column.currency = d.ref.field.currency;
    if (d.ref.field.unit) column.unit = d.ref.field.unit;
    return column;
  });
  if (time?.grain) columns.push({ key: TIME_COLUMN_KEY, kind: 'time', type: 'timestamp' });
  const takenKeys = new Set([...columns.map((c) => c.key), ...metricOrder]);
  const currency = planCurrency(root, metrics, options.currency, takenKeys);
  if (currency?.mode === 'split') {
    columns.push({ key: currency.key, kind: 'dimension', type: 'category', role: 'currency' });
  }
  const metricStart = columns.length;
  for (const key of metricOrder) {
    const resolved = model.metricsByKey.get(key);
    if (!resolved) continue;
    if (resolved.kind === 'aggregate') {
      columns.push(metricColumn(key, metricColumnType(resolved), resolved, resolved.def.format));
    } else {
      const first = resolved.references[0];
      const base = first ? model.metricsByKey.get(first) : undefined;
      const type = resolved.def.format?.kind === 'money' ? 'money' : 'decimal';
      columns.push(
        metricColumn(key, type, base?.kind === 'aggregate' ? base : undefined, resolved.def.format),
      );
    }
  }

  if (currency) {
    for (const column of columns.slice(metricStart)) {
      if (column.type !== 'money' && column.format?.kind !== 'money') continue;
      // A fixed currency on the metric's format or field no longer describes the values.
      if (column.format?.currency) {
        const format = { ...column.format };
        delete format.currency;
        column.format = format;
      }
      if (currency.mode === 'convert') {
        column.currency = currency.reportingCurrency;
      } else {
        delete column.currency;
        column.currencyColumn = currency.key;
      }
    }
  }

  // Order and limit.
  const columnKeys = new Set(columns.map((c) => c.key));
  const orderBy = (query.orderBy ?? []).map((o) => {
    if (!columnKeys.has(o.ref))
      fail('invalid_order_by', `orderBy "${o.ref}" is not a selected column`);
    if (o.dir !== 'asc' && o.dir !== 'desc')
      fail('invalid_order_by', `orderBy "${o.ref}": dir must be asc or desc`);
    return { key: o.ref, dir: o.dir };
  });
  const limit = query.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    fail('invalid_limit', `limit must be an integer between 1 and ${MAX_LIMIT}`);
  }

  return {
    root,
    joins,
    dimensions: planDimensions,
    time,
    metrics,
    where,
    having,
    orderBy,
    limit,
    columns,
    currency,
  };
}

/**
 * Decide how the plan's money metrics avoid adding different currencies (R2.22) and mark them.
 * Nothing to do when no metric aggregates money, or when every money field it aggregates has the
 * same fixed currency and that is the reporting currency (or there is nothing to convert into).
 */
function planCurrency(
  root: PlanSource,
  metrics: PlanMetric[],
  options: CurrencyOptions | undefined,
  takenKeys: ReadonlySet<string>,
): PlanCurrency | undefined {
  const money = metrics.filter(
    (m): m is PlanAggregateMetric => m.kind === 'aggregate' && isMoneyAggregate(m.metric),
  );
  const fields = new Map<string, FieldDef>();
  for (const m of money) if (m.ref) fields.set(m.ref.field.key, m.ref.field);
  if (fields.size === 0) return undefined;
  const fixed = new Set([...fields.values()].map((f) => f.currency ?? null));
  const single = fixed.size === 1 ? [...fixed][0] : null;

  let plan: PlanCurrency | undefined;
  const reporting = options?.reportingCurrency;
  if (reporting && options.rates) {
    if (single === reporting) return undefined;
    const timeField = root.entityType.timeField
      ? root.entityType.fields.find(
          (f) =>
            f.key === root.entityType.timeField && (f.type === 'date' || f.type === 'timestamp'),
        )
      : undefined;
    plan = {
      mode: 'convert',
      reportingCurrency: reporting,
      rates: options.rates,
      date: timeField ? { source: root, field: timeField } : undefined,
    };
  } else {
    if (single) return undefined;
    if (fields.size > 1) {
      fail(
        'ambiguous_currency',
        `metrics sum money fields ${[...fields.keys()].map((k) => `"${k}"`).join(' and ')}, whose currencies may differ; without a reporting currency and a rate table the result can only be split by one field's currency`,
        { fields: [...fields.keys()] },
      );
    }
    const [field] = fields.values();
    if (!field) return undefined;
    let key = CURRENCY_COLUMN_KEY;
    for (let i = 2; takenKeys.has(key); i++) key = `${CURRENCY_COLUMN_KEY}_${i}`;
    plan = { mode: 'split', ref: { source: root, field }, key };
  }
  for (const m of money) m.money = true;
  return plan;
}

/** Validate without keeping the plan. Same errors as {@link planQuery}. */
export function validateQuery(
  query: SemanticQuery,
  model: SemanticModel,
  options: PlanOptions = {},
): void {
  planQuery(query, model, options);
}
