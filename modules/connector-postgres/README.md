# @tessera/connector-postgres

The PostgreSQL database connector (Spec 02, R2.14, R2.15). It reads one table or one read-only query from a PostgreSQL database in pages and yields raw records for the parser of the data source. It knows nothing about entity types, parsers or tenants.

The package contributes one connector definition, `postgresConnector` (key `postgres`), through `manifest: ModuleManifest` (key `connector_postgres`). The API and the worker load it from `TESSERA_MODULES` (docs/adr/0009).

## Exports

| Export                                                             | Purpose                                                                                       |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `manifest`                                                         | The module manifest with `connectors: [postgresConnector]`                                    |
| `postgresConnector`, `POSTGRES_CONNECTOR_KEY`                      | The `ConnectorDefinition<PostgresConnectorConfig>` and its key `postgres`                     |
| `postgresConfigSchema`, `PostgresConnectorConfig`, `...Input`      | Zod schema and types for a data source's `config`                                             |
| `postgresCheckpointSchema`, `PostgresCheckpoint`, `readCheckpoint` | The stored checkpoint shape and the guard that ignores one recorded for another cursor column |

## Configuration

```ts
{
  connectionString: string;          // secret; postgres:// or postgresql://
  mode:
    | { kind: 'table'; schema?: string /* default 'public' */; table: string }
    | { kind: 'query'; sql: string };
  cursorColumn?: string;             // incremental loads; absent means a full refresh each run
  idColumn?: string;                 // external id of each record and tie-breaker in paging
  pageSize?: number;                 // 100 to 10000, default 1000
  statementTimeoutMs?: number;       // 1000 to 600000, default 30000
}
```

`secretFields` is `['connectionString']`: the platform encrypts it at rest and masks it on read. Identifiers (`schema`, `table`, `cursorColumn`, `idColumn`) must match `^[A-Za-z_][A-Za-z0-9_]*$` and are always double-quoted in generated SQL, so case is preserved.

### Table mode, full refresh

```json
{
  "connectionString": "postgres://reader:secret@db.example.internal:5432/analytics",
  "mode": { "kind": "table", "schema": "public", "table": "activity" },
  "idColumn": "id"
}
```

Every run reads the whole table, ordered by `idColumn` (or the first column), with `LIMIT`/`OFFSET` paging inside one repeatable-read transaction. The checkpoint stays `null`; records whose content has not changed are deduplicated by content hash (R2.4).

### Table mode, incremental

```json
{
  "connectionString": "postgres://reader:secret@db.example.internal:5432/analytics",
  "mode": { "kind": "table", "schema": "public", "table": "activity" },
  "cursorColumn": "recorded_at",
  "idColumn": "id",
  "pageSize": 1000
}
```

Rows are read in `cursorColumn` order above the stored checkpoint. With an `idColumn` the connector pages by keyset on `(cursor, id)`, which reads each page in constant time and loses no row when several rows share a cursor value. Without an `idColumn` it pages by offset above the stored lower bound, which is still tie-safe but slower on large tables; configure both whenever possible.

The checkpoint stored after a successful run is the highest cursor value seen, in the database's own text form, together with the column it belongs to:

```json
{ "column": "recorded_at", "value": "2026-01-02 17:40:00+00" }
```

The next run reads `WHERE "recorded_at" > '2026-01-02 17:40:00+00'`. A checkpoint recorded for a different column is ignored and the run starts from the beginning.

### Query mode

```json
{
  "connectionString": "postgres://reader:secret@db.example.internal:5432/analytics",
  "mode": {
    "kind": "query",
    "sql": "SELECT m.id, m.quantity, p.name AS party_name, m.moved_at FROM movement m JOIN party p ON p.id = m.party_id"
  },
  "cursorColumn": "id",
  "idColumn": "id"
}
```

The query is wrapped as `SELECT src.* FROM (<sql>) AS src`, so paging, ordering and the cursor predicate apply to its result. The schema accepts a single statement that starts with `SELECT` or `WITH` and contains no semicolon; every column the cursor or id refers to must be in the query's output.

## Behaviour

- `fetch` opens one connection (`max: 1`) per call and closes it when the iteration ends or is abandoned. All statements run in one `READ ONLY`, `REPEATABLE READ` transaction with `SET LOCAL statement_timeout`, so a run reads a consistent snapshot and can never change the source, whatever the configured SQL says.
- Each row becomes `fetchedRecord(payload, externalId)`: the payload is the row with JSON-safe values (dates as ISO strings, bigints and numerics as strings, `bytea` as base64, non-finite numbers as text); `externalId` is the `idColumn` value as text, or `null` when no id column is configured.
- A page is `done` when it is shorter than `pageSize`. A run with no new rows yields one empty page and keeps the stored checkpoint.
- `test` connects, runs `SELECT 1`, then the source query with `LIMIT 0`, and reports `Connected to <host>:<port>/<db>; the source query returns N columns.` Connection refused, unresolved host, connect timeout, authentication failure, missing relation or column, statement timeout and read-only violations each become one sentence; the password and the full connection string are scrubbed from every message.
- `discoverStreams` returns one stream, `default`, named `<schema>.<table>` or `query`. `describeSchema` returns the column names from the `LIMIT 0` probe.

## Limits

- One stream per data source; use one source per table or query.
- Rows whose cursor value is `NULL` are never loaded in incremental mode: they cannot be ordered or resumed from.
- A row whose cursor value becomes equal to the stored checkpoint after the run that produced it is not read by the next run (the predicate is strictly greater). Use a monotonic cursor such as an updated-at timestamp set by a trigger, or a sequence.
- Query mode accepts one `SELECT` or `WITH ... SELECT`; a data-modifying CTE cannot be expressed inside the subquery and the database refuses it (`0A000`), as it refuses any function that writes (`25006`).
- Paging a full refresh by offset is quadratic in the number of pages; prefer incremental mode for tables beyond a few hundred thousand rows.
- Other database engines (MySQL, SQL Server) are T2.13 and reuse this connector's configuration shape behind dialects.

## Security

- The connection string is the only secret; it is encrypted at rest by the platform and never appears in a log line or a `test` message. Give the connector a dedicated read-only database role: the transaction is read-only in any case, but least privilege also limits what a query may read.
- Identifiers are validated by the schema and quoted; the configured SQL is never interpolated with user values and runs with the bind parameters the connector supplies.
- `statementTimeoutMs` bounds every statement; keep it low for interactive `test` calls and raise it for large incremental loads.

## Rules

- Import packages only (`@tessera/connector-sdk`, `@tessera/core`), never `apps/` or another module. dependency-cruiser enforces it.
- Tests use Testcontainers (`postgres:16`); fixtures use generic words (activity, party, item, movement, category).
