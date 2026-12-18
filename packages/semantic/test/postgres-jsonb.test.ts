import { describe, expect, it } from 'vitest';
import {
  compile,
  escapeLike,
  fieldExpression,
  postgresJsonbDialect,
  type SemanticQuery,
} from '../src';
import { ACTIVITY_TYPE_ID, model, PARTY_TYPE_ID } from './fixture';

const run = (query: SemanticQuery) => compile(query, model, postgresJsonbDialect);
const oneLine = (sql: string) => sql.replace(/\s+/g, ' ').trim();

describe('PostgresJsonbDialect: field expressions', () => {
  const field = (key: string) => {
    const f = model.entityTypesByKey.get('activity')?.fields.find((x) => x.key === key);
    if (!f) throw new Error(key);
    return f;
  };
  it('reads each semantic type from its physical JSON layout', () => {
    expect(fieldExpression('r', field('occurred_at'))).toBe(
      `("r"."data"->>'occurred_at')::timestamptz`,
    );
    expect(fieldExpression('r', field('due_on'))).toBe(`("r"."data"->>'due_on')::date`);
    expect(fieldExpression('r', field('amount'))).toBe(
      `("r"."data"->'amount'->>'amount')::numeric`,
    );
    expect(fieldExpression('r', field('weight'))).toBe(`("r"."data"->'weight'->>'value')::numeric`);
    expect(fieldExpression('r', field('items'))).toBe(`("r"."data"->>'items')::bigint`);
    expect(fieldExpression('r', field('rate'))).toBe(`("r"."data"->>'rate')::numeric`);
    expect(fieldExpression('r', field('note'))).toBe(`"r"."data"->>'note'`);
    expect(fieldExpression('r', field('category'))).toBe(`"r"."data"->>'category'`);
    expect(fieldExpression('r', field('flagged'))).toBe(`("r"."data"->>'flagged')::boolean`);
    expect(fieldExpression('r1', field('counterparty'))).toBe(
      `("r1"."data"->>'counterparty')::uuid`,
    );
  });
  it('escapes quotes in JSON keys and identifiers', () => {
    expect(fieldExpression('r', { key: "it's", name: 'x', type: 'text' })).toBe(
      `"r"."data"->>'it''s'`,
    );
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });
});

describe('PostgresJsonbDialect: aggregations', () => {
  it('compiles every aggregation with the entity type predicate and no tenant predicate', () => {
    const { sql, params, columns } = run({
      metrics: [
        'total_amount',
        'activity_count',
        'party_count',
        'avg_items',
        'min_rate',
        'max_weight',
      ],
      dimensions: [],
      filters: [],
    });
    expect(sql).toBe(
      [
        `SELECT SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "activity_count", COUNT(DISTINCT ("r"."data"->>'counterparty')::uuid) AS "party_count", AVG(("r"."data"->>'items')::bigint) AS "avg_items", MIN(("r"."data"->>'rate')::numeric) AS "min_rate", MAX(("r"."data"->'weight'->>'value')::numeric) AS "max_weight"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $1`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID]);
    expect(sql).not.toMatch(/tenant/);
    expect(columns.map((c) => c.key)).toEqual([
      'total_amount',
      'activity_count',
      'party_count',
      'avg_items',
      'min_rate',
      'max_weight',
    ]);
  });

  it('groups by dimension ordinals and orders by output columns', () => {
    const { sql, params } = run({
      metrics: ['total_amount'],
      dimensions: ['activity.category', 'activity.flagged'],
      filters: [],
      orderBy: [
        { ref: 'total_amount', dir: 'desc' },
        { ref: 'activity.category', dir: 'asc' },
      ],
      limit: 25,
    });
    expect(sql).toBe(
      [
        `SELECT "r"."data"->>'category' AS "activity.category", ("r"."data"->>'flagged')::boolean AS "activity.flagged", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $1`,
        `GROUP BY 1, 2`,
        `ORDER BY "total_amount" DESC, "activity.category" ASC`,
        `LIMIT 25`,
      ].join('\n'),
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID]);
  });

  it('applies metric-level filters with FILTER (WHERE ...)', () => {
    const { sql, params } = run({ metrics: ['flagged_amount'], dimensions: [], filters: [] });
    expect(oneLine(sql)).toContain(
      `SUM(("r"."data"->'amount'->>'amount')::numeric) FILTER (WHERE ("r"."data"->>'flagged')::boolean = $2) AS "flagged_amount"`,
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID, true]);
  });
});

describe('PostgresJsonbDialect: time', () => {
  it('truncates to the grain and bounds the range as >= from AND < to', () => {
    const { sql, params, columns } = run({
      metrics: ['activity_count'],
      dimensions: [],
      filters: [],
      time: { from: '2026-01-01', to: '2026-04-01', grain: 'month' },
      orderBy: [{ ref: 'time', dir: 'asc' }],
    });
    expect(sql).toBe(
      [
        `SELECT date_trunc('month', ("r"."data"->>'occurred_at')::timestamptz) AS "time", COUNT(*) AS "activity_count"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::timestamptz >= $2 AND ("r"."data"->>'occurred_at')::timestamptz < $3`,
        `GROUP BY 1`,
        `ORDER BY "time" ASC`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID, '2026-01-01', '2026-04-01']);
    expect(columns[0]).toEqual({ key: 'time', kind: 'time', type: 'timestamp' });
  });

  it('uses an explicit date dimension without a grain as a plain range filter', () => {
    const { sql, columns } = run({
      metrics: ['activity_count'],
      dimensions: [],
      filters: [],
      time: { field: 'activity.due_on', from: '2026-01-01', to: '2026-02-01' },
    });
    expect(sql).toContain(
      `("r"."data"->>'due_on')::date >= $2 AND ("r"."data"->>'due_on')::date < $3`,
    );
    expect(sql).not.toContain('date_trunc');
    expect(columns.map((c) => c.key)).toEqual(['activity_count']);
  });
});

describe('PostgresJsonbDialect: filters', () => {
  const where = (filters: SemanticQuery['filters']) => {
    const { sql, params } = run({ metrics: ['activity_count'], dimensions: [], filters });
    const match = /WHERE "r"\."entity_type_id" = \$1 AND (.*)\nLIMIT/s.exec(sql);
    return { clause: match?.[1], params: params.slice(1) };
  };

  it('compiles each operator with parameters', () => {
    expect(where([{ ref: 'activity.category', op: 'eq', value: 'a' }])).toEqual({
      clause: `"r"."data"->>'category' = $2`,
      params: ['a'],
    });
    expect(where([{ ref: 'activity.category', op: 'neq', value: 'a' }])).toEqual({
      clause: `"r"."data"->>'category' <> $2`,
      params: ['a'],
    });
    expect(where([{ ref: 'activity.category', op: 'in', value: ['a', 'b'] }])).toEqual({
      clause: `"r"."data"->>'category' = ANY($2)`,
      params: [['a', 'b']],
    });
    expect(where([{ ref: 'activity.due_on', op: 'in', value: ['2026-01-02'] }])).toEqual({
      clause: `("r"."data"->>'due_on')::date = ANY($2::text[]::date[])`,
      params: [['2026-01-02']],
    });
    expect(where([{ ref: 'activity.items', op: 'between', value: [1, 5] }])).toEqual({
      clause: `("r"."data"->>'items')::bigint BETWEEN $2 AND $3`,
      params: [1, 5],
    });
    expect(where([{ ref: 'activity.note', op: 'contains', value: '50%' }])).toEqual({
      clause: `"r"."data"->>'note' ILIKE $2 ESCAPE '\\'`,
      params: ['%50\\%%'],
    });
    expect(where([{ ref: 'activity.note', op: 'is_null' }])).toEqual({
      clause: `"r"."data"->>'note' IS NULL`,
      params: [],
    });
    expect(where([{ ref: 'activity.note', op: 'is_not_null' }])).toEqual({
      clause: `"r"."data"->>'note' IS NOT NULL`,
      params: [],
    });
    expect(where([{ ref: 'activity.items', op: 'gt', value: 1 }])).toEqual({
      clause: `("r"."data"->>'items')::bigint > $2`,
      params: [1],
    });
    expect(where([{ ref: 'activity.items', op: 'gte', value: 1 }])).toEqual({
      clause: `("r"."data"->>'items')::bigint >= $2`,
      params: [1],
    });
    expect(where([{ ref: 'activity.items', op: 'lt', value: 1 }])).toEqual({
      clause: `("r"."data"->>'items')::bigint < $2`,
      params: [1],
    });
    expect(where([{ ref: 'activity.items', op: 'lte', value: 1 }])).toEqual({
      clause: `("r"."data"->>'items')::bigint <= $2`,
      params: [1],
    });
    expect(where([{ ref: 'activity.due_on', op: 'gte', value: '2026-01-01' }])).toEqual({
      clause: `("r"."data"->>'due_on')::date >= $2`,
      params: ['2026-01-01'],
    });
  });

  it('numbers parameters in order across predicate kinds', () => {
    const { sql, params } = run({
      metrics: ['total_amount'],
      dimensions: ['activity.category'],
      filters: [
        { ref: 'activity.flagged', op: 'eq', value: false },
        { ref: 'total_amount', op: 'gte', value: 100 },
      ],
      time: { from: '2026-01-01', to: '2026-02-01' },
    });
    expect(sql).toBe(
      [
        `SELECT "r"."data"->>'category' AS "activity.category", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::timestamptz >= $2 AND ("r"."data"->>'occurred_at')::timestamptz < $3 AND ("r"."data"->>'flagged')::boolean = $4`,
        `GROUP BY 1`,
        `HAVING SUM(("r"."data"->'amount'->>'amount')::numeric) >= $5`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID, '2026-01-01', '2026-02-01', false, 100]);
  });
});

describe('PostgresJsonbDialect: joins and formulas', () => {
  it('joins a related entity type in one hop', () => {
    const { sql, params } = run({
      metrics: ['total_amount'],
      dimensions: ['party.region'],
      filters: [{ ref: 'party.name', op: 'contains', value: 'co' }],
    });
    expect(sql).toBe(
      [
        `SELECT "r1"."data"->>'region' AS "party.region", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"`,
        `FROM "records" "r"`,
        `LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'counterparty')::uuid AND "r1"."entity_type_id" = $2`,
        `WHERE "r"."entity_type_id" = $1 AND "r1"."data"->>'name' ILIKE $3 ESCAPE '\\'`,
        `GROUP BY 1`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID, PARTY_TYPE_ID, '%co%']);
  });

  it('computes formula metrics in an outer select with NULLIF, pulling in hidden aggregates', () => {
    const { sql, params, columns } = run({
      metrics: ['avg_amount'],
      dimensions: ['activity.category'],
      filters: [{ ref: 'avg_amount', op: 'gt', value: 10 }],
      orderBy: [{ ref: 'avg_amount', dir: 'desc' }],
      limit: 5,
    });
    expect(sql).toBe(
      [
        `SELECT "q"."activity.category", (("q"."total_amount")::numeric / NULLIF(("q"."activity_count")::numeric, 0)) AS "avg_amount"`,
        `FROM (`,
        `  SELECT "r"."data"->>'category' AS "activity.category", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "activity_count"`,
        `  FROM "records" "r"`,
        `  WHERE "r"."entity_type_id" = $1`,
        `  GROUP BY 1`,
        `) "q"`,
        `WHERE (("q"."total_amount")::numeric / NULLIF(("q"."activity_count")::numeric, 0)) > $2`,
        `ORDER BY "avg_amount" DESC`,
        `LIMIT 5`,
      ].join('\n'),
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID, 10]);
    expect(columns.map((c) => c.key)).toEqual(['activity.category', 'avg_amount']);
  });

  it('respects precedence and negation in formulas', () => {
    const { sql } = run({
      metrics: ['flagged_share', 'total_amount'],
      dimensions: [],
      filters: [],
    });
    expect(sql).toContain(
      `((("q"."flagged_amount")::numeric / NULLIF(("q"."total_amount")::numeric, 0)) * 100) AS "flagged_share", "q"."total_amount"`,
    );
    expect(sql).toContain(
      `FILTER (WHERE ("r"."data"->>'flagged')::boolean = $2) AS "flagged_amount"`,
    );
  });
});
