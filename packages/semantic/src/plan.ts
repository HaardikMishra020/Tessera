/**
 * The dialect-agnostic query plan: what the planner hands a {@link Dialect}. Every reference in
 * it is resolved, so a dialect never looks the model up and never validates.
 */
import type {
  EntityTypeDef,
  FieldDef,
  FilterOp,
  MetricFormat,
  ResolvedAggregateMetric,
  SemanticFieldType,
} from './model';
import type { FormulaNode } from './formula';

export type TimeGrain = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** A record source in the plan: the root entity type or one joined through a reference field. */
export interface PlanSource {
  alias: string;
  entityType: EntityTypeDef;
}

export interface PlanJoin {
  source: PlanSource;
  /** Reference field on the root whose value is the joined record's id. */
  viaField: FieldDef;
}

/** A field of a source, the unit every expression is built from. */
export interface PlanFieldRef {
  source: PlanSource;
  field: FieldDef;
}

export interface PlanDimension {
  key: string;
  ref: PlanFieldRef;
}

export interface PlanTime {
  ref: PlanFieldRef;
  from: string;
  to: string;
  grain: TimeGrain | undefined;
}

export interface PlanFieldFilter {
  ref: PlanFieldRef;
  op: FilterOp;
  value: unknown;
}

export interface PlanAggregateMetric {
  kind: 'aggregate';
  key: string;
  metric: ResolvedAggregateMetric;
  /** Field the aggregation runs over; undefined only for count. */
  ref: PlanFieldRef | undefined;
  /** Metric-level filters (FILTER (WHERE ...)). */
  filters: PlanFieldFilter[];
  /** False when the metric is only computed for a formula and not returned. */
  selected: boolean;
}

export interface PlanFormulaMetric {
  kind: 'formula';
  key: string;
  ast: FormulaNode;
}

export type PlanMetric = PlanAggregateMetric | PlanFormulaMetric;

export interface PlanMetricFilter {
  /** Key of an aggregate or formula metric. */
  metricKey: string;
  op: FilterOp;
  value: unknown;
}

export interface PlanOrderBy {
  key: string;
  dir: 'asc' | 'desc';
}

export interface ColumnMeta {
  key: string;
  kind: 'dimension' | 'metric' | 'time';
  type: SemanticFieldType;
  format?: MetricFormat;
  currency?: string;
  unit?: string;
}

export interface QueryPlan {
  root: PlanSource;
  joins: PlanJoin[];
  dimensions: PlanDimension[];
  time: PlanTime | undefined;
  metrics: PlanMetric[];
  /** Pre-aggregation filters on dimension fields. */
  where: PlanFieldFilter[];
  /** Post-aggregation filters on metrics. */
  having: PlanMetricFilter[];
  orderBy: PlanOrderBy[];
  limit: number;
  /** Output columns in result order. */
  columns: ColumnMeta[];
}

export interface Dialect {
  compile(plan: QueryPlan): { sql: string; params: unknown[] };
}
