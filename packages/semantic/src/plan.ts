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
  /**
   * True for a sum, average, minimum or maximum over a money field while the plan has a
   * {@link PlanCurrency}: the amount is converted, or the result split by currency (R2.22).
   */
  money: boolean;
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
  /** ISO 4217 code of every value in a money column. */
  currency?: string;
  /**
   * A money column split by currency (R2.22): the key of the column holding each row's ISO code.
   * Set instead of {@link currency} when no rate table converts the amounts.
   */
  currencyColumn?: string;
  /** `currency` marks the implicit dimension a money result is split by; it names no field. */
  role?: 'currency';
  unit?: string;
}

/**
 * A rate table as the compiler uses it (validated upstream by `fxRatesSchema`): one unit of
 * `currency` is worth `rate` units of `baseCurrency` from `validFrom` until that currency's next rate.
 */
export interface CurrencyRates {
  baseCurrency: string;
  rates: readonly { currency: string; validFrom: string; rate: string }[];
}

/** The tenant's currency settings, passed to the planner (R2.22). */
export interface CurrencyOptions {
  reportingCurrency?: string | undefined;
  rates?: CurrencyRates | undefined;
}

/**
 * How money metrics of a plan are kept from adding different currencies (R2.22):
 * - `convert`: every amount is converted into `reportingCurrency` at the latest rate on or before
 *   the record's date (`date`, the root entity type's time field; today when it has none);
 * - `split`: the result gains an implicit dimension `key` holding the currency of `ref`.
 */
export type PlanCurrency =
  | {
      mode: 'convert';
      reportingCurrency: string;
      rates: CurrencyRates;
      date: PlanFieldRef | undefined;
    }
  | { mode: 'split'; ref: PlanFieldRef; key: string };

/**
 * Something the caller should know about a result that is still correct: today only a missing
 * rate (R2.23), whose amounts were left out of the converted total.
 */
export interface QueryWarning {
  code: 'fx_rate_missing';
  /** The currency without a rate. */
  currency: string;
  /** Earliest record date (YYYY-MM-DD) in the result's scope that has no rate. */
  missingFrom: string;
  message: string;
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
  /** Set when a money metric would otherwise add different currencies (R2.22). */
  currency: PlanCurrency | undefined;
}

export interface Dialect {
  compile(plan: QueryPlan): { sql: string; params: unknown[] };
  /**
   * For a plan that converts money: a query returning one row per currency whose amounts in the
   * plan's scope have no rate, as `{ currency, missing_from }` (R2.23). Undefined otherwise.
   */
  compileCurrencyCheck?(plan: QueryPlan): { sql: string; params: unknown[] } | undefined;
}
