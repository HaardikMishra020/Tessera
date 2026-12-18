# @tessera/connector-rest

Connector module for JSON HTTP APIs (Spec 02, R2.13). It contributes one `ConnectorDefinition` (`rest_api`) through a `ModuleManifest` (`connector_rest`); the API and the worker load it by package name from `TESSERA_MODULES` (ADR 0009).

## Responsibility

The connector calls one endpoint that lists records, finds the records array at `recordsPath` in the JSON response and yields each element as a raw record (payload: the element as returned; `externalId`: the value at `idField`, when configured). It follows the configured pagination until a page is empty, the cursor or next URL is missing, or `pageLimit` pages have been fetched. With `incremental` configured, the highest `checkpointPath` value seen in a run becomes the checkpoint and the next run sends it as `param`, starting pagination over.

- `test(config)` performs the first request and reports the status and the number of records found at `recordsPath`, or the first problem in one sentence (status with a hint, non-JSON body, missing records array, network error). Nothing is thrown from `test`, and no secret is ever echoed; messages name the host only.
- `discoverStreams(config)` returns the single stream `default`, named after the host.
- `describeSchema(config)` returns the union of keys across the records of the first page.
- `fetch(config, stream, checkpoint)` yields one page per HTTP response; `done` is true on the last.

Requests time out after 15 seconds. Secrets are `auth.token`, `auth.password` and `auth.value`; the platform encrypts those paths at rest and masks them on read.

## Configuration

```json
{
  "url": "https://api.example.com/v1/activities",
  "method": "GET",
  "headers": { "x-client": "tessera" },
  "query": { "region": "north" },
  "auth": { "kind": "bearer", "token": "..." },
  "recordsPath": "data.items",
  "idField": "id",
  "pagination": {
    "kind": "page",
    "param": "page",
    "start": 1,
    "sizeParam": "per_page",
    "size": 100
  },
  "incremental": {
    "param": "updated_since",
    "checkpointPath": "updated_at",
    "initial": "2026-01-01T00:00:00Z"
  },
  "pageLimit": 1000
}
```

- `auth`: `{ "kind": "none" }`, `{ "kind": "bearer", "token" }` (`Authorization: Bearer`), `{ "kind": "basic", "username", "password" }` (`Authorization: Basic`), or `{ "kind": "header", "name", "value" }` (any header).
- `recordsPath`: dot path to the array (`data.items`, `results[0].rows`); `""` or `"$"` when the response itself is the array.
- `pagination`: `none`; `page` (query parameter counting from `start`, optional `sizeParam`/`size`; a page shorter than `size` is the last); `cursor` (`cursorPath` read from the response, sent back as `param`); `next_url` (`path` read from the response, followed as is).
- `incremental`: `param` receives the checkpoint value; `checkpointPath` is the record field whose maximum becomes the checkpoint; `initial` is sent on the first run. Numbers compare numerically, strings lexically (ISO timestamps sort correctly).
- `body`: JSON sent with `POST`. Pagination and incremental parameters always travel on the query string.

### Checkpoint

```json
{ "page": 7, "incremental": "2026-12-18T09:15:00Z" }
```

`page`, `cursor` or `nextUrl` records where the run ended and is informational; only `incremental` is read by the next run.

## Limits

- JSON responses only; XML and CSV endpoints are out of scope.
- No OAuth flows or token refresh: supply a long-lived token or API key.
- Rate limits are reported (HTTP 429) but not retried inside a run; lower the schedule frequency instead.
- Without `incremental`, every run refetches everything; the platform deduplicates by content hash (R2.4).

## Tests

`test/` runs with an injected `fetchImpl` (`createRestConnector({ fetchImpl })`) and recorded fixtures under `test/fixtures`; nothing touches the network.
