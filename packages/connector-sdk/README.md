# @tessera/connector-sdk

What every connector shares, and what the platform needs from a connector's output.

- `Connector<TConfig>`: validate config, test the connection, fetch `FetchedRecord`s from a checkpoint. Scheduled connectors (Google Sheets, API, database) implement this in Spec 02; the CSV and XLSX upload connector lives inside the API because it has no schedule.
- `FetchedRecord` and `contentHash(payload)`: canonical JSON hashing so re-fetching the same content creates no new raw record (raw records are unique on source and content hash).
- `parseTabular(bytes, { kind, skipRows, sheet })`: CSV (delimiter sniffed, BOM stripped) and XLSX (first sheet by default) into header names and string cells. Type conversion is the parser's job.
- `ObjectStorage` with `S3ObjectStorage` (MinIO locally, any S3-compatible store in production) and `MemoryObjectStorage` for tests.

Depends on nothing else in the repository.
