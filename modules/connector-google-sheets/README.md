# @tessera/connector-google-sheets

Connector module for Google Sheets shared by link (Spec 02, R2.12). It contributes one `ConnectorDefinition` (`google_sheets`) through a `ModuleManifest` (`connector_google_sheets`); the API and the worker load it by package name from `TESSERA_MODULES` (ADR 0009).

## Responsibility

Given a link to a spreadsheet shared with "anyone with the link", the connector downloads one tab through the CSV export endpoint (`https://docs.google.com/spreadsheets/d/<id>/export?format=csv&gid=<gid>`), parses it with `parseTabular` from `@tessera/connector-sdk` (delimiter sniffing, BOM handling, duplicate header names) and yields every row as a raw record whose payload is the row's cells keyed by header. Each run is a full refresh: the checkpoint is always `null` and the platform deduplicates by content hash (R2.4).

- `test(config)` downloads the tab and reports the row count and columns, or the first problem in one sentence: not shared (HTTP 401/403, or a sign-in page), not found (HTTP 404), another status, or a network error. Nothing is thrown from `test`.
- `discoverStreams(config)` returns the single stream `default`, named `Sheet gid <gid>`.
- `describeSchema(config)` returns the header columns.
- `fetch(config)` yields pages of 1000 records; `done` is true on the last page. Rows are identified by `idColumn` when configured, otherwise `externalId` is `null` (a row number is not stable across refreshes).

Requests time out after 15 seconds. The connector reads no secrets (`secretFields: []`).

## Configuration

```json
{
  "url": "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0",
  "gid": "0",
  "headerRow": 1,
  "idColumn": "Ref"
}
```

- `url`: a `https://docs.google.com/spreadsheets/d/<id>/...` link; `/edit#gid=`, `/edit?gid=`, `/export?gid=` and bare `/d/<id>` shapes are accepted. Published-to-web links (`/d/e/<id>/pub`) are not.
- `gid` (optional): the tab id; defaults to the `gid` in the link, then to `0` (the first tab).
- `headerRow` (optional, default 1): 1-based row holding the column names; rows above it are skipped.
- `idColumn` (optional): header of a column whose value is the row's stable external id.

## Limits

- The sheet must be shared with anyone who has the link; private sheets and Workspace-restricted sheets are reported as not shared. OAuth access is out of scope.
- One tab per data source; add a second data source for another tab.
- Full refresh only: deleted rows are not detected, and identical rows collapse into one raw record.
- Google's export caps very large sheets; for those, use the file upload connector or a REST source.

## Tests

`test/` runs with an injected `fetchImpl` (`createGoogleSheetsConnector({ fetchImpl })`) and recorded fixtures under `test/fixtures`; nothing touches the network.
