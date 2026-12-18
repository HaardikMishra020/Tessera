# Spec 02 gate: query log

Pages `overview` and `by_region` on tenant `demo`, opened by `viewer@demo.local` on 2026-12-18T11:44:02.397Z. The portal captured every `POST /api/v1/semantic/query` body the widgets and the filter bar sent (`page.on('request')`); each distinct body was then sent again as the Viewer with `?explain=true`, which returns the SQL the API compiled and ran.

## Isolation

The SQL below names no tenant: it has no `tenant_id` predicate and no tenant parameter. Isolation comes from the row-level security policies on every tenant-scoped table, applied because the API runs each query inside `tenantScope()`. The same definitions from tenant A's session answer 400 because tenant A's semantic model has no such metric or dimension (see README.md, cross-tenant checks).

## Queries

### 1. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [],
  "filters": []
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1
LIMIT 1000
```

### 2. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "record_count"
  ],
  "dimensions": [],
  "filters": []
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1
LIMIT 1000
```

### 3. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "average_amount"
  ],
  "dimensions": [],
  "filters": []
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT (("q"."total_amount")::numeric / NULLIF(("q"."record_count")::numeric, 0)) AS "average_amount"
FROM (
  SELECT SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "record_count"
  FROM "records" "r"
  WHERE "r"."entity_type_id" = $1
) "q"
LIMIT 1000
```

### 4. line_chart on `overview` (13 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [],
  "filters": [],
  "time": {
    "field": "transaction.occurred_at",
    "from": "2025-12-01",
    "to": "2027-01-01",
    "grain": "month"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT date_trunc('month', ("r"."data"->>'occurred_at')::date) AS "time", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3
GROUP BY 1
LIMIT 1000
```

### 5. bar_chart on `overview` (5 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "transaction.category"
  ],
  "filters": [],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ],
  "limit": 10
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1
GROUP BY 1
ORDER BY "total_amount" DESC
LIMIT 10
```

### 6. table on `overview` (8 rows)

Request body:

```json
{
  "metrics": [
    "total_amount",
    "record_count"
  ],
  "dimensions": [
    "transaction.counterparty"
  ],
  "filters": [],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ],
  "limit": 100
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT ("r"."data"->>'counterparty')::uuid AS "transaction.counterparty", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1
GROUP BY 1
ORDER BY "total_amount" DESC
LIMIT 100
```

### 7. filter choices on `overview` (5 rows)

Request body:

```json
{
  "metrics": [],
  "dimensions": [
    "transaction.category"
  ],
  "filters": [],
  "limit": 500
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1
GROUP BY 1
LIMIT 500
```

### 8. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ]
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND "r"."data"->>'category' = ANY($2)
LIMIT 1000
```

### 9. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "record_count"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ]
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND "r"."data"->>'category' = ANY($2)
LIMIT 1000
```

### 10. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "average_amount"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ]
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT (("q"."total_amount")::numeric / NULLIF(("q"."record_count")::numeric, 0)) AS "average_amount"
FROM (
  SELECT SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "record_count"
  FROM "records" "r"
  WHERE "r"."entity_type_id" = $1 AND "r"."data"->>'category' = ANY($2)
) "q"
LIMIT 1000
```

### 11. line_chart on `overview` (13 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "time": {
    "field": "transaction.occurred_at",
    "from": "2025-12-01",
    "to": "2027-01-01",
    "grain": "month"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT date_trunc('month', ("r"."data"->>'occurred_at')::date) AS "time", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
GROUP BY 1
LIMIT 1000
```

### 12. bar_chart on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "transaction.category"
  ],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ],
  "limit": 10
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND "r"."data"->>'category' = ANY($2)
GROUP BY 1
ORDER BY "total_amount" DESC
LIMIT 10
```

### 13. table on `overview` (8 rows)

Request body:

```json
{
  "metrics": [
    "total_amount",
    "record_count"
  ],
  "dimensions": [
    "transaction.counterparty"
  ],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ],
  "limit": 100
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT ("r"."data"->>'counterparty')::uuid AS "transaction.counterparty", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND "r"."data"->>'category' = ANY($2)
GROUP BY 1
ORDER BY "total_amount" DESC
LIMIT 100
```

### 14. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
LIMIT 1000
```

### 15. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "record_count"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
LIMIT 1000
```

### 16. kpi_card on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "average_amount"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT (("q"."total_amount")::numeric / NULLIF(("q"."record_count")::numeric, 0)) AS "average_amount"
FROM (
  SELECT SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "record_count"
  FROM "records" "r"
  WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
) "q"
LIMIT 1000
```

### 17. line_chart on `overview` (3 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01",
    "grain": "month"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT date_trunc('month', ("r"."data"->>'occurred_at')::date) AS "time", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
GROUP BY 1
LIMIT 1000
```

### 18. bar_chart on `overview` (1 row)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "transaction.category"
  ],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ],
  "limit": 10,
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
GROUP BY 1
ORDER BY "total_amount" DESC
LIMIT 10
```

### 19. table on `overview` (8 rows)

Request body:

```json
{
  "metrics": [
    "total_amount",
    "record_count"
  ],
  "dimensions": [
    "transaction.counterparty"
  ],
  "filters": [
    {
      "ref": "transaction.category",
      "op": "in",
      "value": [
        "rent"
      ]
    }
  ],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ],
  "limit": 100,
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT ("r"."data"->>'counterparty')::uuid AS "transaction.counterparty", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
GROUP BY 1
ORDER BY "total_amount" DESC
LIMIT 100
```

### 20. bar_chart on `by_region` (4 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "party.region"
  ],
  "filters": [],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ]
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r1"."data"->>'region' AS "party.region", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"
FROM "records" "r"
LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'counterparty')::uuid AND "r1"."entity_type_id" = $2
WHERE "r"."entity_type_id" = $1
GROUP BY 1
ORDER BY "total_amount" DESC
LIMIT 1000
```

### 21. table on `by_region` (4 rows)

Request body:

```json
{
  "metrics": [
    "total_amount",
    "record_count",
    "average_amount"
  ],
  "dimensions": [
    "party.region"
  ],
  "filters": [],
  "orderBy": [
    {
      "ref": "total_amount",
      "dir": "desc"
    }
  ]
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "q"."party.region", "q"."total_amount", "q"."record_count", (("q"."total_amount")::numeric / NULLIF(("q"."record_count")::numeric, 0)) AS "average_amount"
FROM (
  SELECT "r1"."data"->>'region' AS "party.region", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount", COUNT(*) AS "record_count"
  FROM "records" "r"
  LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'counterparty')::uuid AND "r1"."entity_type_id" = $2
  WHERE "r"."entity_type_id" = $1
  GROUP BY 1
) "q"
ORDER BY "total_amount" DESC
LIMIT 1000
```

## No SQL in widget code

`e2e/gate-01.no-sql.ts` scanned 116 source files under `packages/widgets/src`, `modules/platform-bi/src`, `apps/web` (tests and comments excluded) for `SELECT`, `FROM <table>`, `INSERT INTO` and `JOIN`.

Matches: none.

<details>
<summary>Files scanned</summary>

- `apps/web/app/(portal)/[pageKey]/page.tsx`
- `apps/web/app/(portal)/layout.tsx`
- `apps/web/app/(portal)/page.tsx`
- `apps/web/app/(portal)/sign-in/page.tsx`
- `apps/web/app/(portal)/sign-in/sign-in-form.tsx`
- `apps/web/app/(portal)/widgets-gallery/page.tsx`
- `apps/web/app/admin/audit/page.tsx`
- `apps/web/app/admin/entity-types/[key]/page.tsx`
- `apps/web/app/admin/entity-types/new/page.tsx`
- `apps/web/app/admin/entity-types/page.tsx`
- `apps/web/app/admin/layout.tsx`
- `apps/web/app/admin/menus/[key]/page.tsx`
- `apps/web/app/admin/menus/new/page.tsx`
- `apps/web/app/admin/menus/page.tsx`
- `apps/web/app/admin/page.tsx`
- `apps/web/app/admin/pages/[key]/page.tsx`
- `apps/web/app/admin/pages/new/page.tsx`
- `apps/web/app/admin/pages/page.tsx`
- `apps/web/app/admin/semantic/[kind]/[key]/page.tsx`
- `apps/web/app/admin/semantic/[kind]/new/page.tsx`
- `apps/web/app/admin/semantic/page.tsx`
- `apps/web/app/admin/sources/[id]/page.tsx`
- `apps/web/app/admin/sources/new/page.tsx`
- `apps/web/app/admin/sources/page.tsx`
- `apps/web/app/admin/uploads/[key]/page.tsx`
- `apps/web/app/admin/uploads/page.tsx`
- `apps/web/app/admin/users/page.tsx`
- `apps/web/app/healthz/route.ts`
- `apps/web/app/layout.tsx`
- `apps/web/app/not-found.tsx`
- `apps/web/app/tenant-not-found/page.tsx`
- `apps/web/components/admin/act-as-select.tsx`
- `apps/web/components/admin/action-button.tsx`
- `apps/web/components/admin/api-error.tsx`
- `apps/web/components/admin/client-api.ts`
- `apps/web/components/admin/config-objects.tsx`
- `apps/web/components/admin/create-tenant-form.tsx`
- `apps/web/components/admin/create-user-form.tsx`
- `apps/web/components/admin/entity-type-create-form.tsx`
- `apps/web/components/admin/hydration-marker.tsx`
- `apps/web/components/admin/json-editor-form.tsx`
- `apps/web/components/admin/mapping-editor/column-row.tsx`
- `apps/web/components/admin/mapping-editor/index.ts`
- `apps/web/components/admin/mapping-editor/locale-form.tsx`
- `apps/web/components/admin/mapping-editor/mapping-editor.tsx`
- `apps/web/components/admin/mapping-editor/preview-table.tsx`
- `apps/web/components/admin/mapping-editor/transform-form.tsx`
- `apps/web/components/admin/schema-outline.tsx`
- `apps/web/components/admin/sign-out-button.tsx`
- `apps/web/components/admin/sources/config-form.tsx`
- `apps/web/components/admin/sources/health-badge.tsx`
- `apps/web/components/admin/sources/run-now-button.tsx`
- `apps/web/components/admin/sources/schedule-editor.tsx`
- `apps/web/components/admin/sources/source-mapping-editor.tsx`
- `apps/web/components/admin/sources/source-runs.tsx`
- `apps/web/components/admin/sources/source-schedule-form.tsx`
- `apps/web/components/admin/sources/source-settings.tsx`
- `apps/web/components/admin/sources/source-wizard.tsx`
- `apps/web/components/admin/sources/test-connection.tsx`
- `apps/web/components/admin/tenant-gate.tsx`
- `apps/web/components/admin/upload-form.tsx`
- `apps/web/components/admin/upload-mapping-editor.tsx`
- `apps/web/components/admin/user-roles-form.tsx`
- `apps/web/components/portal/gallery.tsx`
- `apps/web/components/portal/menu.tsx`
- `apps/web/components/portal/page-renderer.tsx`
- `apps/web/components/portal/portal-shell.tsx`
- `apps/web/components/portal/sign-out-button.tsx`
- `apps/web/components/portal/use-choice-data.ts`
- `apps/web/components/portal/use-widget-query.ts`
- `apps/web/components/portal/widget-registry.ts`
- `apps/web/components/portal/widget-slot.tsx`
- `apps/web/lib/admin/api.ts`
- `apps/web/lib/admin/keys.ts`
- `apps/web/lib/admin/mapping-table.ts`
- `apps/web/lib/admin/session.ts`
- `apps/web/lib/admin/sources.ts`
- `apps/web/lib/admin/types.ts`
- `apps/web/lib/api.ts`
- `apps/web/lib/config.ts`
- `apps/web/lib/portal/filters.ts`
- `apps/web/lib/portal/grid.ts`
- `apps/web/lib/portal/navigation.ts`
- `apps/web/lib/portal/query-client.ts`
- `apps/web/lib/portal/server.ts`
- `apps/web/next-env.d.ts`
- `apps/web/next.config.ts`
- `apps/web/proxy.ts`
- `modules/platform-bi/src/index.ts`
- `modules/platform-bi/src/pages/viewer.ts`
- `packages/widgets/src/core-widgets.ts`
- `packages/widgets/src/format.ts`
- `packages/widgets/src/gallery.tsx`
- `packages/widgets/src/index.ts`
- `packages/widgets/src/registry.ts`
- `packages/widgets/src/schemas/index.ts`
- `packages/widgets/src/schemas/options.ts`
- `packages/widgets/src/schemas/query-spec.ts`
- `packages/widgets/src/schemas/validate.ts`
- `packages/widgets/src/types.ts`
- `packages/widgets/src/widgets/bar-chart/component.tsx`
- `packages/widgets/src/widgets/bar-chart/examples.ts`
- `packages/widgets/src/widgets/chart-data.ts`
- `packages/widgets/src/widgets/columns.ts`
- `packages/widgets/src/widgets/filter-bar/component.tsx`
- `packages/widgets/src/widgets/filter-bar/examples.ts`
- `packages/widgets/src/widgets/filter-bar/presets.ts`
- `packages/widgets/src/widgets/frame.tsx`
- `packages/widgets/src/widgets/kpi-card/component.tsx`
- `packages/widgets/src/widgets/kpi-card/examples.ts`
- `packages/widgets/src/widgets/line-chart/component.tsx`
- `packages/widgets/src/widgets/line-chart/examples.ts`
- `packages/widgets/src/widgets/table/component.tsx`
- `packages/widgets/src/widgets/table/examples.ts`
- `packages/widgets/src/widgets/text-block/component.tsx`
- `packages/widgets/src/widgets/text-block/examples.ts`

</details>

The only data path from the UI is `POST /api/v1/semantic/query` (`apps/web/lib/portal/query-client.ts`); widgets receive rows and column metadata and never fetch.
