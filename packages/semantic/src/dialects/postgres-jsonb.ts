/**
 * Postgres dialect for the JSONB `records` table (docs/ARCHITECTURE.md, typed data layer).
 *
 * Physical shape it targets (created by Spec 01, T1.7):
 *   records(id uuid, tenant_id uuid, entity_type_id uuid, data jsonb, created_at, updated_at)
 * Row-level security filters tenants, so the SQL never names tenant_id. Every value is a
 * numbered parameter; every identifier is quoted; JSON keys are escaped string literals.
 */
import type { FormulaNode } from '../formula';
import type { FieldDef, FilterOp, SemanticFieldType } from '../model';
import type {
  Dialect,
  PlanAggregateMetric,
  PlanCurrency,
  PlanFieldFilter,
  PlanFieldRef,
  PlanMetricFilter,
  QueryPlan,
} from '../plan';
import { TIME_COLUMN_KEY } from '../query';

export const RECORDS_TABLE = 'records';

class ParamSink {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

/** Quote an SQL identifier (column alias, table alias). Doubles embedded quotes. */
export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Quote a JSON key as an SQL string literal. Keys come from configuration, but never trust them. */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const CAST_BY_TYPE: Partial<Record<SemanticFieldType, string>> = {
  timestamp: 'timestamptz',
  date: 'date',
  integer: 'bigint',
  decimal: 'numeric',
  boolean: 'boolean',
  reference: 'uuid',
};

/** The typed SQL expression that reads `field` from a source's `data` column. */
export function fieldExpression(alias: string, field: FieldDef): string {
  const data = `${quoteIdentifier(alias)}."data"`;
  const key = quoteLiteral(field.key);
  switch (field.type) {
    case 'money':
      return `(${data}->${key}->>'amount')::numeric`;
    case 'quantity':
      return `(${data}->${key}->>'value')::numeric`;
    case 'text':
    case 'category':
      return `${data}->>${key}`;
    case 'location':
      return `${data}->${key}`;
    case 'attachment':
      return `${data}->>${key}`;
    default: {
      const cast = CAST_BY_TYPE[field.type];
      return cast ? `(${data}->>${key})::${cast}` : `${data}->>${key}`;
    }
  }
}

function refExpression(ref: PlanFieldRef): string {
  return fieldExpression(ref.source.alias, ref.field);
}

/** The ISO code stored with a money value (`{ amount, currency }`, see the parser-sdk normaliser). */
export function currencyExpression(alias: string, field: FieldDef): string {
  return `${quoteIdentifier(alias)}."data"->${quoteLiteral(field.key)}->>'currency'`;
}

/** Name of the rate table CTE a converting query starts with. */
const FX_TABLE = 'fx';

/**
 * Everything a converting query needs to look rates up: the CTE holding the rate table, the
 * record date each amount converts at and the reporting currency's placeholder. The rate table is
 * passed as three text array parameters, with the base currency at 1 from the beginning of time.
 */
interface Conversion {
  cte: string;
  date: string;
  /** Placeholder of the reporting currency, or null when it is the base and converts at 1. */
  reporting: string | null;
}

function conversionOf(
  currency: Extract<PlanCurrency, { mode: 'convert' }>,
  params: ParamSink,
): Conversion {
  const { rates, reportingCurrency } = currency;
  const all = [
    { currency: rates.baseCurrency, validFrom: '-infinity', rate: '1' },
    ...rates.rates.filter((r) => r.currency !== rates.baseCurrency),
  ];
  const codes = params.add(all.map((r) => r.currency));
  const from = params.add(all.map((r) => r.validFrom));
  const values = params.add(all.map((r) => r.rate));
  const reporting = reportingCurrency === rates.baseCurrency ? null : params.add(reportingCurrency);
  // Text arrays, cast per element: the driver serialises text[] but not date[] or numeric[].
  const cte = `WITH ${quoteIdentifier(FX_TABLE)} ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest(${codes}::text[], ${from}::text[], ${values}::text[]) AS "t" ("c", "d", "r"))`;
  let date = 'CURRENT_DATE';
  if (currency.date) {
    const expr = refExpression(currency.date);
    date = currency.date.field.type === 'date' ? expr : `(${expr} AT TIME ZONE 'UTC')::date`;
  }
  return { cte, date, reporting };
}

/** The rate of `code` on `date`: the latest one valid on or before it, NULL when there is none. */
function rateExpression(code: string, date: string): string {
  const fx = quoteIdentifier(FX_TABLE);
  return `(SELECT ${fx}."rate" FROM ${fx} WHERE ${fx}."currency" = ${code} AND ${fx}."valid_from" <= ${date} ORDER BY ${fx}."valid_from" DESC LIMIT 1)`;
}

/** An amount in the reporting currency; NULL (left out of every aggregate) when a rate is missing. */
function convertedAmount(ref: PlanFieldRef, conversion: Conversion): string {
  const amount = refExpression(ref);
  const code = currencyExpression(ref.source.alias, ref.field);
  const toBase = `${amount} * ${rateExpression(code, conversion.date)}`;
  return conversion.reporting === null
    ? `(${toBase})`
    : `(${toBase} / ${rateExpression(conversion.reporting, conversion.date)})`;
}

/** Escape LIKE metacharacters so a contains filter matches them literally. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * SQL element type of an `in` array for a typed field. `= ANY($n)` against a typed expression
 * makes Postgres infer `$n` as, say, `date[]`, an array type the driver cannot serialise; binding
 * it as `text[]` and casting (`$n::text[]::date[]`) compares like with like. Text-valued fields
 * need no cast.
 */
function arrayCastOf(field: FieldDef): string | undefined {
  if (field.type === 'money' || field.type === 'quantity') return 'numeric';
  return CAST_BY_TYPE[field.type];
}

function comparison(
  expr: string,
  op: FilterOp,
  value: unknown,
  params: ParamSink,
  arrayCast?: string,
): string {
  switch (op) {
    case 'eq':
      return `${expr} = ${params.add(value)}`;
    case 'neq':
      return `${expr} <> ${params.add(value)}`;
    case 'gt':
      return `${expr} > ${params.add(value)}`;
    case 'gte':
      return `${expr} >= ${params.add(value)}`;
    case 'lt':
      return `${expr} < ${params.add(value)}`;
    case 'lte':
      return `${expr} <= ${params.add(value)}`;
    case 'in':
      return `${expr} = ANY(${params.add(value)}${arrayCast ? `::text[]::${arrayCast}[]` : ''})`;
    case 'between': {
      const [low, high] = value as [unknown, unknown];
      return `${expr} BETWEEN ${params.add(low)} AND ${params.add(high)}`;
    }
    case 'contains':
      return `${expr} ILIKE ${params.add(`%${escapeLike(String(value))}%`)} ESCAPE '\\'`;
    case 'is_null':
      return `${expr} IS NULL`;
    case 'is_not_null':
      return `${expr} IS NOT NULL`;
  }
}

function fieldFilter(filter: PlanFieldFilter, params: ParamSink): string {
  return comparison(
    refExpression(filter.ref),
    filter.op,
    filter.value,
    params,
    arrayCastOf(filter.ref.field),
  );
}

function aggregateExpression(
  metric: PlanAggregateMetric,
  params: ParamSink,
  conversion: Conversion | undefined,
): string {
  const { aggregation } = metric.metric.def;
  const operand = !metric.ref
    ? '*'
    : metric.money && conversion
      ? convertedAmount(metric.ref, conversion)
      : refExpression(metric.ref);
  let expr: string;
  switch (aggregation) {
    case 'sum':
      expr = `SUM(${operand})`;
      break;
    case 'avg':
      expr = `AVG(${operand})`;
      break;
    case 'min':
      expr = `MIN(${operand})`;
      break;
    case 'max':
      expr = `MAX(${operand})`;
      break;
    case 'count':
      expr = `COUNT(${operand})`;
      break;
    case 'count_distinct':
      expr = `COUNT(DISTINCT ${operand})`;
      break;
  }
  if (metric.filters.length > 0) {
    const where = metric.filters.map((f) => fieldFilter(f, params)).join(' AND ');
    expr = `${expr} FILTER (WHERE ${where})`;
  }
  return expr;
}

function formulaExpression(node: FormulaNode, innerAlias: string): string {
  switch (node.kind) {
    case 'number':
      return node.value;
    case 'ref':
      return `(${quoteIdentifier(innerAlias)}.${quoteIdentifier(node.key)})::numeric`;
    case 'neg':
      return `(-${formulaExpression(node.operand, innerAlias)})`;
    case 'binary': {
      const left = formulaExpression(node.left, innerAlias);
      const right = formulaExpression(node.right, innerAlias);
      if (node.op === '/') return `(${left} / NULLIF(${right}, 0))`;
      return `(${left} ${node.op} ${right})`;
    }
  }
}

function metricFilter(filter: PlanMetricFilter, expr: string, params: ParamSink): string {
  return comparison(expr, filter.op, filter.value, params, 'numeric');
}

const INNER_ALIAS = 'q';

/** FROM with its joins, and the WHERE conditions every query of a plan shares. */
function scopeOf(plan: QueryPlan, params: ParamSink): { from: string[]; where: string[] } {
  const from = [`FROM ${quoteIdentifier(RECORDS_TABLE)} ${quoteIdentifier(plan.root.alias)}`];
  const where: string[] = [
    `${quoteIdentifier(plan.root.alias)}."entity_type_id" = ${params.add(plan.root.entityType.id)}`,
  ];
  for (const join of plan.joins) {
    const alias = quoteIdentifier(join.source.alias);
    from.push(
      `LEFT JOIN ${quoteIdentifier(RECORDS_TABLE)} ${alias} ON ${alias}."id" = ${refExpression({
        source: plan.root,
        field: join.viaField,
      })} AND ${alias}."entity_type_id" = ${params.add(join.source.entityType.id)}`,
    );
  }
  if (plan.time) {
    const expr = refExpression(plan.time.ref);
    where.push(`${expr} >= ${params.add(plan.time.from)}`, `${expr} < ${params.add(plan.time.to)}`);
  }
  for (const filter of plan.where) where.push(fieldFilter(filter, params));
  return { from, where };
}

/**
 * Compile a plan to one SELECT. With formula metrics the aggregation becomes a subquery and the
 * formulas, their filters, ordering and limit sit in the outer query. A plan that converts money
 * starts with the rate table as a CTE; one that splits money groups by the amounts' currency.
 */
export class PostgresJsonbDialect implements Dialect {
  compile(plan: QueryPlan): { sql: string; params: unknown[] } {
    const params = new ParamSink();
    const conversion =
      plan.currency?.mode === 'convert' ? conversionOf(plan.currency, params) : undefined;
    const aggregates = plan.metrics.filter((m): m is PlanAggregateMetric => m.kind === 'aggregate');
    const formulas = plan.metrics.filter((m) => m.kind === 'formula');
    const aggregateByKey = new Map(aggregates.map((m) => [m.key, m]));

    // Inner select list: dimensions, time bucket, currency, aggregates (requested or needed by a formula).
    const selectList: string[] = [];
    const groupBy: string[] = [];
    for (const dimension of plan.dimensions) {
      selectList.push(`${refExpression(dimension.ref)} AS ${quoteIdentifier(dimension.key)}`);
      groupBy.push(String(selectList.length));
    }
    if (plan.time?.grain) {
      selectList.push(
        `date_trunc('${plan.time.grain}', ${refExpression(plan.time.ref)}) AS ${quoteIdentifier(TIME_COLUMN_KEY)}`,
      );
      groupBy.push(String(selectList.length));
    }
    if (plan.currency?.mode === 'split') {
      const { ref, key } = plan.currency;
      selectList.push(
        `${currencyExpression(ref.source.alias, ref.field)} AS ${quoteIdentifier(key)}`,
      );
      groupBy.push(String(selectList.length));
    }

    const { from, where } = scopeOf(plan, params);

    for (const metric of aggregates) {
      selectList.push(
        `${aggregateExpression(metric, params, conversion)} AS ${quoteIdentifier(metric.key)}`,
      );
    }

    const having: string[] = [];
    const outerWhere: string[] = [];
    for (const filter of plan.having) {
      const aggregate = aggregateByKey.get(filter.metricKey);
      if (aggregate) {
        having.push(
          metricFilter(filter, aggregateExpression(aggregate, params, conversion), params),
        );
      } else {
        const formula = formulas.find((m) => m.key === filter.metricKey);
        if (formula)
          outerWhere.push(
            metricFilter(filter, formulaExpression(formula.ast, INNER_ALIAS), params),
          );
      }
    }

    const lines = [`SELECT ${selectList.join(', ')}`, ...from, `WHERE ${where.join(' AND ')}`];
    if (groupBy.length > 0) lines.push(`GROUP BY ${groupBy.join(', ')}`);
    if (having.length > 0) lines.push(`HAVING ${having.join(' AND ')}`);

    const orderBy = plan.orderBy.map((o) => `${quoteIdentifier(o.key)} ${o.dir.toUpperCase()}`);
    const tail = [
      ...(orderBy.length > 0 ? [`ORDER BY ${orderBy.join(', ')}`] : []),
      `LIMIT ${plan.limit}`,
    ];
    const head = conversion ? [conversion.cte] : [];

    if (formulas.length === 0) {
      return { sql: [...head, ...lines, ...tail].join('\n'), params: params.values };
    }

    // Outer query: project the requested columns, compute formulas, filter on them, order, limit.
    const outerSelect: string[] = [];
    for (const column of plan.columns) {
      const formula = formulas.find((m) => m.key === column.key);
      if (formula) {
        outerSelect.push(
          `${formulaExpression(formula.ast, INNER_ALIAS)} AS ${quoteIdentifier(column.key)}`,
        );
      } else {
        outerSelect.push(`${quoteIdentifier(INNER_ALIAS)}.${quoteIdentifier(column.key)}`);
      }
    }
    const outer = [
      ...head,
      `SELECT ${outerSelect.join(', ')}`,
      `FROM (`,
      ...lines.map((l) => `  ${l}`),
      `) ${quoteIdentifier(INNER_ALIAS)}`,
    ];
    if (outerWhere.length > 0) outer.push(`WHERE ${outerWhere.join(' AND ')}`);
    return { sql: [...outer, ...tail].join('\n'), params: params.values };
  }

  /**
   * R2.23: for each currency, the earliest record date in the plan's scope (time range, filters,
   * each money metric's own filters) whose amount has no rate, or whose date has no rate for the
   * reporting currency. One branch per money field, or per filtered metric when no metric reads the
   * field unfiltered; an unfiltered branch already covers every filtered metric on its field.
   */
  compileCurrencyCheck(plan: QueryPlan): { sql: string; params: unknown[] } | undefined {
    if (plan.currency?.mode !== 'convert') return undefined;
    const money = plan.metrics.filter(
      (m): m is PlanAggregateMetric & { ref: PlanFieldRef } =>
        m.kind === 'aggregate' && m.money && m.ref !== undefined,
    );
    if (money.length === 0) return undefined;
    const params = new ParamSink();
    const conversion = conversionOf(plan.currency, params);
    const { from, where } = scopeOf(plan, params);

    const byField = new Map<string, (PlanAggregateMetric & { ref: PlanFieldRef })[]>();
    for (const m of money)
      byField.set(m.ref.field.key, [...(byField.get(m.ref.field.key) ?? []), m]);
    const branches: string[] = [];
    for (const metrics of byField.values()) {
      const unfiltered = metrics.find((m) => m.filters.length === 0);
      for (const metric of unfiltered ? [unfiltered] : metrics) {
        const { ref } = metric;
        const code = currencyExpression(ref.source.alias, ref.field);
        const own = rateExpression(code, conversion.date);
        const missing =
          conversion.reporting === null
            ? `${own} IS NULL`
            : `(${own} IS NULL OR ${rateExpression(conversion.reporting, conversion.date)} IS NULL)`;
        const currency =
          conversion.reporting === null
            ? code
            : `CASE WHEN ${own} IS NULL THEN ${code} ELSE ${conversion.reporting} END`;
        const conditions = [
          ...where,
          `${refExpression(ref)} IS NOT NULL`,
          missing,
          ...metric.filters.map((f) => fieldFilter(f, params)),
        ];
        branches.push(
          [
            `  SELECT ${currency} AS "currency", ${conversion.date} AS "on"`,
            ...from.map((l) => `  ${l}`),
            `  WHERE ${conditions.join(' AND ')}`,
          ].join('\n'),
        );
      }
    }
    const sql = [
      conversion.cte,
      `SELECT "m"."currency", to_char(MIN("m"."on"), 'YYYY-MM-DD') AS "missing_from"`,
      `FROM (`,
      branches.join('\n  UNION ALL\n'),
      `) "m"`,
      `GROUP BY 1`,
      `ORDER BY 1`,
    ].join('\n');
    return { sql, params: params.values };
  }
}

export const postgresJsonbDialect = new PostgresJsonbDialect();
