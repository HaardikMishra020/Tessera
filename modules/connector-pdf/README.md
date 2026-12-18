# @tessera/connector-pdf

Connector module for PDF documents (Spec 03, R3.9 to R3.12). It contributes one `ConnectorDefinition` (`pdf`) through a `ModuleManifest` (`connector_pdf`); the API and the worker load it by package name from `TESSERA_MODULES` (ADR 0009).

## Responsibility

A PDF source pulls nothing. Files reach it through `POST /sources/:id/files` (multipart, one or more `.pdf` files of at most 32 MB each, permission `sources.manage`). The connector declares the optional file capability of the connector contract (`files` on `ConnectorDefinition`, in `@tessera/connector-sdk`); the API route works for any connector that declares it and refuses sources of connectors that do not.

- `files.inspect(file)` reads the file locally with `unpdf`: page count, pages with text, characters of text, images painted, and a text preview (the first 2,000 characters, pages separated by a blank line). It refuses, with one sentence, a file that is not a readable PDF (including a password-protected one), has more than 600 pages, or has no extractable text and no images. A scanned page (an image, no text layer) is accepted with an empty preview.
- `test(config)` writes, reads and deletes a probe object in object storage and reports whether that worked, in one sentence.
- `discoverStreams` returns the single stream `default` ("Uploaded files").
- `fetch` yields nothing: every file already became a raw record when it was uploaded.

## Configuration

```json
{ "description": "Monthly account statements" }
```

`description` is optional (at most 500 characters). There are no secrets.

## Raw record per file

The API stores each accepted file in object storage at `tenants/<tenant id>/sources/<source id>/files/<sha256 of the bytes>.pdf` and writes one raw record whose `content_hash` is that SHA-256 (so the same bytes under any name create nothing new, R2.4), whose `storage_key` column holds the key, and whose payload is:

```json
{
  "fileName": "statement-2026-11.pdf",
  "contentType": "application/pdf",
  "size": 4535,
  "contentHash": "<sha256 hex>",
  "storageKey": "tenants/<tenant id>/sources/<source id>/files/<sha256>.pdf",
  "pageCount": 1,
  "pagesWithText": 1,
  "textLength": 1043,
  "imageCount": 0,
  "textPreview": "Harbourline Demo Bank\nAccount statement ..."
}
```

A parser reads the document itself from object storage with `storage.get(payload.storageKey)`; the preview is for screens and quick checks, not for extraction.

## Fixtures

`fixtures/demo/pdf/` holds three invented statements written by `pnpm demo:pdfs` (`scripts/make-demo-pdfs.ts`); the tests in `test/` and `apps/api/test/files.test.ts` read them.
