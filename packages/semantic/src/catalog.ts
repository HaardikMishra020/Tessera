/**
 * The semantic catalog (Spec 04, R4.6): everything a query builder may offer for one tenant,
 * derived from the same built model and the same rules {@link planQuery} validates against, so a
 * choice the catalog offers is a query the API accepts. A builder reads the catalog and never has
 * to know entity types, relations or which operator suits which field type.
 */
import {
  type EntityTypeDef,
  type FilterOp,
  type MetricFormat,
  type ResolvedDimension,
  type SemanticFieldType,
  type SemanticModel,
} from './model';
import {
  checkFilter,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  SemanticQueryError,
  TIME_COLUMN_KEY,
  TIME_GRAINS,
  type PlanOptions,
  type TimeGrain,
} from './query';

/** Every operator the planner knows, in the order a builder should offer them. */
export const FILTER_OPERATORS: readonly FilterOp[] = [
  'eq',
  'neq',
  'in',
  'between',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'is_null',
  'is_not_null',
];

/** A value of the shape each operator needs; only the shape matters to {@link checkFilter}. */
const SAMPLE_VALUES: Readonly<Record<FilterOp, unknown>> = {
  eq: 'x',
  neq: 'x',
  in: ['x'],
  between: ['a', 'b'],
  gt: 'x',
  gte: 'x',
  lt: 'x',
  lte: 'x',
  contains: 'x',
  is_null: undefined,
  is_not_null: undefined,
};

/**
 * The operators a filter on a field of `type` may use. Asks {@link checkFilter} itself, so this
 * list cannot drift from what the planner accepts.
 */
export function filterOperatorsFor(type: SemanticFieldType): FilterOp[] {
  return FILTER_OPERATORS.filter((op) => {
    try {
      checkFilter('catalog', type, op, SAMPLE_VALUES[op]);
      return true;
    } catch (e) {
      if (e instanceof SemanticQueryError && e.code === 'invalid_operator') return false;
      throw e;
    }
  });
}

/** How a dimension on another entity type is reached: the reference field on the root. */
export interface CatalogVia {
  field: string;
  label: string;
}

/** A dimension usable alongside a metric (or a first dimension), with its join if it needs one. */
export interface CatalogReach {
  key: string;
  /** Present when the dimension is reached through a relation from the query's root. */
  via?: CatalogVia;
}

/** The dimensions and time dimensions a query rooted where this entry is may combine with it. */
export interface CatalogCompatible {
  dimensions: CatalogReach[];
  timeDimensions: CatalogReach[];
  /** Whether `time` may omit `field` because the root has a default time field. */
  defaultTime: boolean;
}

export interface CatalogMetric {
  key: string;
  name: string;
  format?: MetricFormat;
  /** Entity type the metric aggregates (for grouping in a picker; a builder need not use it). */
  entityType: string;
  entityTypeName: string;
  compatible: CatalogCompatible;
}

export interface CatalogDimension {
  key: string;
  label: string;
  type: SemanticFieldType;
  entityType: string;
  entityTypeName: string;
  currency?: string;
  unit?: string;
  /** Operators a filter on this dimension may use. */
  filterOperators: FilterOp[];
  /** Whether the dimension can be the query's `time.field`. */
  time: boolean;
  /** What a query with no metrics whose first dimension is this one may add. */
  compatible: CatalogCompatible;
}

export interface SemanticCatalog {
  metrics: CatalogMetric[];
  dimensions: CatalogDimension[];
  /** Grains `time.grain` accepts. */
  timeGrains: TimeGrain[];
  /** Column key of the time bucket in results and in `orderBy`. */
  timeColumnKey: string;
  limit: { default: number; max: number };
}

function isTimeType(type: SemanticFieldType): boolean {
  return type === 'timestamp' || type === 'date';
}

/**
 * Build the catalog for `model`, leaving out every entity type `options.canRead` refuses and
 * every metric whose aggregates span more than one entity type (the planner refuses those).
 * Pure.
 */
export function buildCatalog(model: SemanticModel, options: PlanOptions = {}): SemanticCatalog {
  const readable = (entityType: EntityTypeDef): boolean =>
    !options.canRead || options.canRead(entityType.key, entityType);

  const dimensions = [...model.dimensionsByKey.values()].filter((d) => readable(d.entityType));

  // Same reachability rule as the planner: the root itself, or exactly one relation hop away.
  const reachOf = (root: EntityTypeDef, dimension: ResolvedDimension): CatalogReach | undefined => {
    if (dimension.entityType.key === root.key) return { key: dimension.def.key };
    const relations = [...model.relationsByFromField.values()].filter(
      (rel) => rel.from.key === root.key && rel.to.key === dimension.entityType.key,
    );
    const relation = relations[0];
    if (!relation || relations.length > 1) return undefined;
    return {
      key: dimension.def.key,
      via: { field: relation.field.key, label: relation.field.name },
    };
  };

  const compatibleWith = (root: EntityTypeDef): CatalogCompatible => {
    const reach = dimensions.flatMap((d) => {
      const r = reachOf(root, d);
      return r ? [{ r, d }] : [];
    });
    const timeField = root.timeField
      ? root.fields.find((f) => f.key === root.timeField)
      : undefined;
    return {
      dimensions: reach.map(({ r }) => r),
      timeDimensions: reach.filter(({ d }) => isTimeType(d.field.type)).map(({ r }) => r),
      defaultTime: timeField !== undefined && isTimeType(timeField.type),
    };
  };

  const metrics: CatalogMetric[] = [];
  for (const resolved of model.metricsByKey.values()) {
    let root: EntityTypeDef | undefined;
    if (resolved.kind === 'aggregate') {
      root = resolved.entityType;
    } else {
      const roots = new Set<string>();
      for (const ref of resolved.references) {
        const target = model.metricsByKey.get(ref);
        if (target?.kind === 'aggregate') {
          roots.add(target.entityType.key);
          root = target.entityType;
        }
      }
      if (roots.size !== 1) root = undefined;
    }
    if (!root || !readable(root)) continue;
    const def = resolved.def;
    metrics.push({
      key: def.key,
      name: def.name,
      ...(def.format ? { format: def.format } : {}),
      entityType: root.key,
      entityTypeName: root.name,
      compatible: compatibleWith(root),
    });
  }

  return {
    metrics: metrics.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key)),
    dimensions: dimensions
      .map((d) => ({
        key: d.def.key,
        label: d.def.name,
        type: d.field.type,
        entityType: d.entityType.key,
        entityTypeName: d.entityType.name,
        ...(d.field.currency ? { currency: d.field.currency } : {}),
        ...(d.field.unit ? { unit: d.field.unit } : {}),
        filterOperators: filterOperatorsFor(d.field.type),
        time: isTimeType(d.field.type),
        compatible: compatibleWith(d.entityType),
      }))
      .sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key)),
    timeGrains: [...TIME_GRAINS],
    timeColumnKey: TIME_COLUMN_KEY,
    limit: { default: DEFAULT_LIMIT, max: MAX_LIMIT },
  };
}
