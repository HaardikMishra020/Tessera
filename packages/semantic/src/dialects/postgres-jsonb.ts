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

function aggregateExpression(metric: PlanAggregateMetric, params: ParamSink): string {
  const { aggregation } = metric.metric.def;
  const operand = metric.ref ? refExpression(metric.ref) : '*';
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

/**
 * Compile a plan to one SELECT. With formula metrics the aggregation becomes a subquery and the
 * formulas, their filters, ordering and limit sit in the outer query.
 */
export class PostgresJsonbDialect implements Dialect {
  compile(plan: QueryPlan): { sql: string; params: unknown[] } {
    const params = new ParamSink();
    const aggregates = plan.metrics.filter((m): m is PlanAggregateMetric => m.kind === 'aggregate');
    const formulas = plan.metrics.filter((m) => m.kind === 'formula');
    const aggregateByKey = new Map(aggregates.map((m) => [m.key, m]));

    // Inner select list: dimensions, time bucket, aggregates (requested or needed by a formula).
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

    const fromParts = [
      `FROM ${quoteIdentifier(RECORDS_TABLE)} ${quoteIdentifier(plan.root.alias)}`,
    ];
    const where: string[] = [
      `${quoteIdentifier(plan.root.alias)}."entity_type_id" = ${params.add(plan.root.entityType.id)}`,
    ];
    for (const join of plan.joins) {
      const alias = quoteIdentifier(join.source.alias);
      fromParts.push(
        `LEFT JOIN ${quoteIdentifier(RECORDS_TABLE)} ${alias} ON ${alias}."id" = ${refExpression({
          source: plan.root,
          field: join.viaField,
        })} AND ${alias}."entity_type_id" = ${params.add(join.source.entityType.id)}`,
      );
    }
    if (plan.time) {
      const expr = refExpression(plan.time.ref);
      where.push(
        `${expr} >= ${params.add(plan.time.from)}`,
        `${expr} < ${params.add(plan.time.to)}`,
      );
    }
    for (const filter of plan.where) where.push(fieldFilter(filter, params));

    for (const metric of aggregates) {
      selectList.push(`${aggregateExpression(metric, params)} AS ${quoteIdentifier(metric.key)}`);
    }

    const having: string[] = [];
    const outerWhere: string[] = [];
    for (const filter of plan.having) {
      const aggregate = aggregateByKey.get(filter.metricKey);
      if (aggregate) {
        having.push(metricFilter(filter, aggregateExpression(aggregate, params), params));
      } else {
        const formula = formulas.find((m) => m.key === filter.metricKey);
        if (formula)
          outerWhere.push(
            metricFilter(filter, formulaExpression(formula.ast, INNER_ALIAS), params),
          );
      }
    }

    const lines = [`SELECT ${selectList.join(', ')}`, ...fromParts, `WHERE ${where.join(' AND ')}`];
    if (groupBy.length > 0) lines.push(`GROUP BY ${groupBy.join(', ')}`);
    if (having.length > 0) lines.push(`HAVING ${having.join(' AND ')}`);

    const orderBy = plan.orderBy.map((o) => `${quoteIdentifier(o.key)} ${o.dir.toUpperCase()}`);
    const tail = [
      ...(orderBy.length > 0 ? [`ORDER BY ${orderBy.join(', ')}`] : []),
      `LIMIT ${plan.limit}`,
    ];

    if (formulas.length === 0) {
      return { sql: [...lines, ...tail].join('\n'), params: params.values };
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
      `SELECT ${outerSelect.join(', ')}`,
      `FROM (`,
      ...lines.map((l) => `  ${l}`),
      `) ${quoteIdentifier(INNER_ALIAS)}`,
    ];
    if (outerWhere.length > 0) outer.push(`WHERE ${outerWhere.join(' AND ')}`);
    return { sql: [...outer, ...tail].join('\n'), params: params.values };
  }
}

export const postgresJsonbDialect = new PostgresJsonbDialect();
