# Spec 04 gate: query log

Page `cash_overview_mxt4m6h2` on tenant `demo`, 2026-12-18T15:11:39.590Z.

## Isolation

The SQL below names no tenant: it has no `tenant_id` predicate and no tenant parameter. Isolation comes from the row-level security policies on every tenant-scoped table, applied because the API runs each query inside `tenantScope()`.

## Each widget's stored query

Each widget's `query` from the stored document, sent by the administrator to `POST /api/v1/semantic/query?explain=true`.

### 1. widget 1: KPI card (`kpi_card`) (1 row)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4
LIMIT 1000
```

### 2. widget 2: Line chart (`line_chart`) (13 rows)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT date_trunc('month', ("r"."data"->>'occurred_at')::date) AS "time", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4 AND ("r"."data"->>'occurred_at')::date >= $5 AND ("r"."data"->>'occurred_at')::date < $6
GROUP BY 1
LIMIT 1000
```

### 3. widget 3: Bar chart (`bar_chart`) (5 rows)

Request body:

```json
{
  "metrics": [
    "record_count"
  ],
  "dimensions": [
    "transaction.category"
  ],
  "filters": [],
  "orderBy": [
    {
      "ref": "record_count",
      "dir": "desc"
    }
  ],
  "limit": 5
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category", COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1
GROUP BY 1
ORDER BY "record_count" DESC
LIMIT 5
```

### 4. widget 4: Table (`table`) (4 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "party.region"
  ],
  "filters": []
}
```

SQL the API ran (`?explain=true`):

```sql
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT "r1"."data"->>'region' AS "party.region", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'counterparty')::uuid AND "r1"."entity_type_id" = $5
WHERE "r"."entity_type_id" = $4
GROUP BY 1
LIMIT 1000
```

## What the portal sent while the Viewer filtered

Every distinct `POST /api/v1/semantic/query` body the portal sent for `viewer@demo.local` (widgets with the page filters merged in, and the filter bar's choices), captured with `page.on('request')` and sent again as the Viewer with `?explain=true`.

### 1. portal request 1: metrics total_amount (1 row)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4
LIMIT 1000
```

### 2. portal request 2: metrics total_amount, per month, 2025-12-01 to 2027-01-01 (13 rows)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT date_trunc('month', ("r"."data"->>'occurred_at')::date) AS "time", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4 AND ("r"."data"->>'occurred_at')::date >= $5 AND ("r"."data"->>'occurred_at')::date < $6
GROUP BY 1
LIMIT 1000
```

### 3. portal request 3: metrics record_count, by transaction.category (5 rows)

Request body:

```json
{
  "metrics": [
    "record_count"
  ],
  "dimensions": [
    "transaction.category"
  ],
  "filters": [],
  "orderBy": [
    {
      "ref": "record_count",
      "dir": "desc"
    }
  ],
  "limit": 5
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category", COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1
GROUP BY 1
ORDER BY "record_count" DESC
LIMIT 5
```

### 4. portal request 4: metrics total_amount, by party.region (4 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "party.region"
  ],
  "filters": []
}
```

SQL the API ran (`?explain=true`):

```sql
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT "r1"."data"->>'region' AS "party.region", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'counterparty')::uuid AND "r1"."entity_type_id" = $5
WHERE "r"."entity_type_id" = $4
GROUP BY 1
LIMIT 1000
```

### 5. portal request 5: no metric, by transaction.category (5 rows)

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

### 6. portal request 6: metrics total_amount, 1 filter (1 row)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4 AND "r"."data"->>'category' = ANY($5)
LIMIT 1000
```

### 7. portal request 7: metrics total_amount, per month, 2025-12-01 to 2027-01-01, 1 filter (13 rows)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT date_trunc('month', ("r"."data"->>'occurred_at')::date) AS "time", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4 AND ("r"."data"->>'occurred_at')::date >= $5 AND ("r"."data"->>'occurred_at')::date < $6 AND "r"."data"->>'category' = ANY($7)
GROUP BY 1
LIMIT 1000
```

### 8. portal request 8: metrics record_count, by transaction.category, 1 filter (1 row)

Request body:

```json
{
  "metrics": [
    "record_count"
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
      "ref": "record_count",
      "dir": "desc"
    }
  ],
  "limit": 5
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category", COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND "r"."data"->>'category' = ANY($2)
GROUP BY 1
ORDER BY "record_count" DESC
LIMIT 5
```

### 9. portal request 9: metrics total_amount, by party.region, 1 filter (4 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "party.region"
  ],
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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT "r1"."data"->>'region' AS "party.region", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'counterparty')::uuid AND "r1"."entity_type_id" = $5
WHERE "r"."entity_type_id" = $4 AND "r"."data"->>'category' = ANY($6)
GROUP BY 1
LIMIT 1000
```

### 10. portal request 10: metrics total_amount, 2026-03-01 to 2026-06-01, 1 filter (1 row)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4 AND ("r"."data"->>'occurred_at')::date >= $5 AND ("r"."data"->>'occurred_at')::date < $6 AND "r"."data"->>'category' = ANY($7)
LIMIT 1000
```

### 11. portal request 11: metrics total_amount, per month, 2026-03-01 to 2026-06-01, 1 filter (3 rows)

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
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT date_trunc('month', ("r"."data"->>'occurred_at')::date) AS "time", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
WHERE "r"."entity_type_id" = $4 AND ("r"."data"->>'occurred_at')::date >= $5 AND ("r"."data"->>'occurred_at')::date < $6 AND "r"."data"->>'category' = ANY($7)
GROUP BY 1
LIMIT 1000
```

### 12. portal request 12: metrics record_count, by transaction.category, 2026-03-01 to 2026-06-01, 1 filter (1 row)

Request body:

```json
{
  "metrics": [
    "record_count"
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
      "ref": "record_count",
      "dir": "desc"
    }
  ],
  "limit": 5,
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
SELECT "r"."data"->>'category' AS "transaction.category", COUNT(*) AS "record_count"
FROM "records" "r"
WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)
GROUP BY 1
ORDER BY "record_count" DESC
LIMIT 5
```

### 13. portal request 13: metrics total_amount, by party.region, 2026-03-01 to 2026-06-01, 1 filter (4 rows)

Request body:

```json
{
  "metrics": [
    "total_amount"
  ],
  "dimensions": [
    "party.region"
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
  "time": {
    "field": "transaction.occurred_at",
    "from": "2026-03-01",
    "to": "2026-06-01"
  }
}
```

SQL the API ran (`?explain=true`):

```sql
WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))
SELECT "r1"."data"->>'region' AS "party.region", SUM((("r"."data"->'amount'->>'amount')::numeric * (SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = "r"."data"->'amount'->>'currency' AND "fx"."valid_from" <= ("r"."data"->>'occurred_at')::date ORDER BY "fx"."valid_from" DESC LIMIT 1))) AS "total_amount"
FROM "records" "r"
LEFT JOIN "records" "r1" ON "r1"."id" = ("r"."data"->>'counterparty')::uuid AND "r1"."entity_type_id" = $5
WHERE "r"."entity_type_id" = $4 AND ("r"."data"->>'occurred_at')::date >= $6 AND ("r"."data"->>'occurred_at')::date < $7 AND "r"."data"->>'category' = ANY($8)
GROUP BY 1
LIMIT 1000
```

## No SQL in the builder or any widget code

`e2e/gate-01.no-sql.ts` scanned 176 source files under `packages/widgets/src`, `modules/platform-bi/src`, `apps/web` (tests and comments excluded), the builder (`apps/web/components/admin/builder/`, `apps/web/lib/admin/builder*.ts`) included, for `SELECT`, `FROM <table>`, `INSERT INTO` and `JOIN`.

Matches: none.

<details>
<summary>Files scanned</summary>

- `apps/web/app/(portal)/[pageKey]/page.tsx`
- `apps/web/app/(portal)/layout.tsx`
- `apps/web/app/(portal)/page.tsx`
- `apps/web/app/(portal)/sign-in/page.tsx`
- `apps/web/app/(portal)/sign-in/sign-in-form.tsx`
- `apps/web/app/(portal)/widgets-gallery/page.tsx`
- `apps/web/app/admin/ai-usage/page.tsx`
- `apps/web/app/admin/approvals/[id]/page.tsx`
- `apps/web/app/admin/approvals/page.tsx`
- `apps/web/app/admin/assistant/page.tsx`
- `apps/web/app/admin/audit/page.tsx`
- `apps/web/app/admin/entity-types/[key]/page.tsx`
- `apps/web/app/admin/entity-types/new/page.tsx`
- `apps/web/app/admin/entity-types/page.tsx`
- `apps/web/app/admin/layout.tsx`
- `apps/web/app/admin/menus/[key]/page.tsx`
- `apps/web/app/admin/menus/new/page.tsx`
- `apps/web/app/admin/menus/page.tsx`
- `apps/web/app/admin/modules/page.tsx`
- `apps/web/app/admin/onboarding/page.tsx`
- `apps/web/app/admin/page.tsx`
- `apps/web/app/admin/pages/[key]/build/page.tsx`
- `apps/web/app/admin/pages/[key]/page.tsx`
- `apps/web/app/admin/pages/new/build/page.tsx`
- `apps/web/app/admin/pages/new/page.tsx`
- `apps/web/app/admin/pages/page.tsx`
- `apps/web/app/admin/records/[key]/page.tsx`
- `apps/web/app/admin/records/page.tsx`
- `apps/web/app/admin/review/[id]/page.tsx`
- `apps/web/app/admin/review/page.tsx`
- `apps/web/app/admin/roles/[id]/page.tsx`
- `apps/web/app/admin/roles/new/page.tsx`
- `apps/web/app/admin/roles/page.tsx`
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
- `apps/web/components/admin/assistant/page-preview.tsx`
- `apps/web/components/admin/assistant/proposal-actions.tsx`
- `apps/web/components/admin/assistant/proposal-table.tsx`
- `apps/web/components/admin/assistant/request-form.tsx`
- `apps/web/components/admin/assistant/suggest-mapping-button.tsx`
- `apps/web/components/admin/builder/builder.tsx`
- `apps/web/components/admin/builder/canvas.tsx`
- `apps/web/components/admin/builder/dialogs.tsx`
- `apps/web/components/admin/builder/inspector.tsx`
- `apps/web/components/admin/builder/new-page.tsx`
- `apps/web/components/admin/builder/page-settings.tsx`
- `apps/web/components/admin/builder/palette.tsx`
- `apps/web/components/admin/builder/persistence.ts`
- `apps/web/components/admin/builder/query-builder.tsx`
- `apps/web/components/admin/builder/types.ts`
- `apps/web/components/admin/builder/use-buffered.ts`
- `apps/web/components/admin/builder/widget-preview.tsx`
- `apps/web/components/admin/client-api.ts`
- `apps/web/components/admin/config-objects.tsx`
- `apps/web/components/admin/create-tenant-form.tsx`
- `apps/web/components/admin/create-user-form.tsx`
- `apps/web/components/admin/delete-role-button.tsx`
- `apps/web/components/admin/entity-type-create-form.tsx`
- `apps/web/components/admin/hydration-marker.tsx`
- `apps/web/components/admin/json-editor-form.tsx`
- `apps/web/components/admin/json-schema-form/json-schema-fields.tsx`
- `apps/web/components/admin/mapping-editor/column-row.tsx`
- `apps/web/components/admin/mapping-editor/index.ts`
- `apps/web/components/admin/mapping-editor/locale-form.tsx`
- `apps/web/components/admin/mapping-editor/mapping-editor.tsx`
- `apps/web/components/admin/mapping-editor/preview-table.tsx`
- `apps/web/components/admin/mapping-editor/transform-form.tsx`
- `apps/web/components/admin/module-toggle.tsx`
- `apps/web/components/admin/records/record-lineage-drawer.tsx`
- `apps/web/components/admin/records/records-table.tsx`
- `apps/web/components/admin/review/confidence-pill.tsx`
- `apps/web/components/admin/review/review-item-panel.tsx`
- `apps/web/components/admin/role-editor.tsx`
- `apps/web/components/admin/schema-outline.tsx`
- `apps/web/components/admin/sign-out-button.tsx`
- `apps/web/components/admin/sources/ai-parser-editor.tsx`
- `apps/web/components/admin/sources/config-form.tsx`
- `apps/web/components/admin/sources/file-drop.tsx`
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
- `apps/web/components/portal/widget-availability.tsx`
- `apps/web/components/portal/widget-registry.ts`
- `apps/web/components/portal/widget-slot.tsx`
- `apps/web/generated/modules.ts`
- `apps/web/lib/admin/ai-parser.ts`
- `apps/web/lib/admin/ai-usage.ts`
- `apps/web/lib/admin/api.ts`
- `apps/web/lib/admin/assistant.ts`
- `apps/web/lib/admin/builder-context.ts`
- `apps/web/lib/admin/builder-document.ts`
- `apps/web/lib/admin/builder.ts`
- `apps/web/lib/admin/json-schema-form.ts`
- `apps/web/lib/admin/keys.ts`
- `apps/web/lib/admin/lineage.ts`
- `apps/web/lib/admin/mapping-table.ts`
- `apps/web/lib/admin/modules.ts`
- `apps/web/lib/admin/review.ts`
- `apps/web/lib/admin/roles.ts`
- `apps/web/lib/admin/semantic-catalog.ts`
- `apps/web/lib/admin/session.ts`
- `apps/web/lib/admin/sources.ts`
- `apps/web/lib/admin/types.ts`
- `apps/web/lib/admin/user-names.ts`
- `apps/web/lib/api.ts`
- `apps/web/lib/config.ts`
- `apps/web/lib/modules.ts`
- `apps/web/lib/portal/filters.ts`
- `apps/web/lib/portal/grid.ts`
- `apps/web/lib/portal/navigation.ts`
- `apps/web/lib/portal/query-client.ts`
- `apps/web/lib/portal/server.ts`
- `apps/web/lib/portal/widget-types.ts`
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
- `packages/widgets/src/schemas/widget-type.ts`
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
