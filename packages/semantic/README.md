# @tessera/semantic

The semantic layer: the tenant's model of dimensions, metrics and relations, validation of a
semantic query against that model and the caller's permissions, and the compiler that turns a
query into SQL for one store dialect. Widgets and pages never hold SQL (docs/CONSTITUTION.md);
they send a `SemanticQuery` and receive rows plus column metadata.

Spec: `docs/specs/01-metadata-core.md`, R1.25 to R1.28, task T1.10.

## Model

The compiler takes the model as plain data; the tables that persist definitions arrive in later
tasks. `buildModel(definition)` indexes everything by key and rejects dangling references.

| Object        | Holds                                                                                               |
| ------------- | --------------------------------------------------------------------------------------------------- |
| EntityTypeDef | `id` (the stored uuid), `key`, `fields`, optional `timeField` and `readPermission`                  |
| FieldDef      | `key`, `type` (a `SemanticFieldType`), `referenceTo` for references, `currency` / `unit` when fixed |
| DimensionDef  | A field of an entity type to group or filter on; key convention `<entityKey>.<fieldKey>`            |
| MetricDef     | Aggregate: `entityType`, `aggregation`, `field`, optional `filters`; or formula over metric keys    |
| RelationDef   | `fromEntity.field` (a reference field) points at `toEntity`                                         |

Aggregations: `sum`, `count`, `count_distinct`, `avg`, `min`, `max`. `sum` and `avg` need a
numeric field (money, quantity, integer, decimal); `min` and `max` also accept dates and
timestamps. Metric-level `filters` restrict one metric only (`FILTER (WHERE ...)`).

Formula metrics are arithmetic (`+ - * /`, parentheses, numeric literals) over aggregate metric
keys, for example `total_amount / activity_count`. They are parsed, never evaluated as code, and
cannot reference other formulas. Division uses `NULLIF` so an empty denominator yields null.

## Query

```ts
interface SemanticQuery {
  metrics: string[];
  dimensions: string[];
  filters: Filter[]; // { ref, op, value? }; ref is a dimension key (WHERE) or metric key (HAVING)
  time?: {
    field?: string;
    from: string;
    to: string;
    grain?: 'day' | 'week' | 'month' | 'quarter' | 'year';
  };
  orderBy?: { ref: string; dir: 'asc' | 'desc' }[];
  limit?: number; // default 1000, max 10000
}
```

Rules the planner enforces (each violation is a `SemanticQueryError` with a `code`):

- Every aggregate metric in the query, including those a formula needs, belongs to one entity
  type: the root. With no metrics, the first dimension's entity type is the root.
- A dimension on another entity type must be one reference hop from the root through a relation.
  Deeper paths and ambiguous paths are rejected.
- `time.field` names a timestamp or date dimension; without it the root's `timeField` is used.
  `from` is inclusive, `to` exclusive. With a `grain` the bucket is returned as a column keyed
  `time`.
- Operators are checked against the field type: `contains` only on text and category, ordered
  operators only on numbers, dates and timestamps, location and attachment fields only
  `is_null` / `is_not_null`.
- `orderBy` references selected columns only. `limit` is an integer in 1..10000.
- With `canRead(entityKey, entityType)` supplied, every entity type the query reads is checked;
  `readPermission` on the entity type tells the caller which permission key to require.

`compile(query, model, dialect, options)` returns `{ sql, params, columns }`. `columns` carries
each output column's key, kind (`dimension` | `time` | `metric`), semantic type, and format,
currency or unit when known, so a widget can render without knowing SQL types.

## Dialect boundary

The planner produces a `QueryPlan` in which every key is resolved to definitions. A `Dialect`
turns a plan into `{ sql, params }` and is the only place that knows how records are stored.
Changing the store (another database, a partitioned or columnar layout) means another dialect,
not another compiler.

## PostgresJsonbDialect

Targets the `records` table that task T1.7 creates:
`records(id uuid, tenant_id uuid, entity_type_id uuid, data jsonb, created_at, updated_at)`.

Row-level security filters tenants, so the SQL never mentions `tenant_id`; every query carries
`WHERE "r"."entity_type_id" = $1`. All identifiers are quoted, all values are numbered
parameters (`$n`), JSON keys are escaped literals. One related entity joins as
`LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'<field>')::uuid AND "r1"."entity_type_id" = $n`.
Formula metrics wrap the aggregation in a subquery and are computed, filtered and ordered in the
outer SELECT.

Physical JSON layout inside `data`, per semantic field type:

| Type       | JSON value                               | SQL expression                                |
| ---------- | ---------------------------------------- | --------------------------------------------- |
| timestamp  | ISO 8601 string                          | `("r"."data"->>'f')::timestamptz`             |
| date       | `"YYYY-MM-DD"`                           | `("r"."data"->>'f')::date`                    |
| money      | `{"amount": "12.50", "currency": "EUR"}` | `("r"."data"->'f'->>'amount')::numeric`       |
| quantity   | `{"value": "3", "unit": "kg"}`           | `("r"."data"->'f'->>'value')::numeric`        |
| integer    | JSON number                              | `("r"."data"->>'f')::bigint`                  |
| decimal    | string                                   | `("r"."data"->>'f')::numeric`                 |
| text       | string                                   | `"r"."data"->>'f'`                            |
| category   | string                                   | `"r"."data"->>'f'`                            |
| boolean    | JSON boolean                             | `("r"."data"->>'f')::boolean`                 |
| reference  | uuid string of the target record         | `("r"."data"->>'f')::uuid`                    |
| location   | object                                   | not groupable or comparable; null checks only |
| attachment | string                                   | not groupable or comparable; null checks only |

Filter operators: `eq` `=`, `neq` `<>`, `in` `= ANY($n)` (array parameter), `between`
`BETWEEN $a AND $b`, `contains` `ILIKE $n ESCAPE '\'` with `%` `_` `\` escaped, `gt` `gte` `lt`
`lte`, `is_null`, `is_not_null`. Time grain: `date_trunc('<grain>', expr)`.

## Tests

- `test/model.test.ts`: model indexing and every dangling-reference and invalid-definition error.
- `test/query.test.ts`: validation errors, limits, time rules, permissions, column metadata.
- `test/postgres-jsonb.test.ts`: exact SQL and parameter arrays per operator, aggregation,
  grain, join, formula and HAVING.
- `test/postgres-jsonb.integration.test.ts`: runs compiled SQL against a disposable Postgres
  (Testcontainers) with a `records` table in the physical shape above and checks the numbers.
