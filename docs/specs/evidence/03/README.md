# Spec 03 gate evidence

Produced by `pnpm gate:03` (`e2e/gate-03.spec.ts`) on 2026-12-18 at 2026-12-18T15:10:42.596Z.

| | |
| --- | --- |
| Result | every step passed |
| Commit | `326d47abe8168d146b83e4828c1ea34806776464` (checkout at run time) |
| AI provider | `fake`, model `recorded-fixtures` (the API's gateway, `GET /ai/usage`); the recorded outputs of `packages/ai/fixtures`, no model was called |
| Calls this month by model | `fake/recorded-fixtures` 4 calls, 14580 tokens, unknown |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright (`AI_PROVIDER` from `E2E_AI_PROVIDER`); tenant `demo` from `pnpm demo:seed`; Chromium 1280x800 |
| Hosts | demo `http://demo.localhost:3000`, tenant A `http://tenant-a.localhost:3000`, tenant B `http://tenant-b.localhost:3000` |
| Scenario | docs/specs/03-unstructured-ingestion.md, section 2 |

## Counts

| | |
| --- | --- |
| Documents (raw records) on `Statements` | 3: statement-2026-09-scanned.pdf (1 pages, 0 with text), statement-2026-10.pdf (2 pages, 2 with text), statement-2026-11.pdf (1 pages, 1 with text) |
| Seed's upload run | `469f8bc2-3769-42ee-a2ee-33c4baf29931`: succeeded, fetched 3, **written 48**, merged 0, **queued 6**, rejected 0 |
| Re-upload of the same three files | 0 files accepted, 3 duplicates skipped. |
| Preview on statement-2026-09-scanned.pdf | 6 candidates: 0 would be written, 6 would go to the review queue. Read by fake (recorded-fixtures). |
| Review items pending before the decisions | 6 |
| Decisions | **1 corrected and approved, 1 approved as extracted, 1 rejected** |
| Review items pending after | 3 |
| Typed `transaction` records | 1260 before the decisions, 1262 after |
| Overview KPI "Records" (Viewer) | 1,262 |
| AI usage, month 2026-12 | 4 calls, 9100 input and 5480 output tokens, cost unknown (4 unpriced) |

With the fake provider the counts are exact on a fresh seed: the printed statements' 48 rows (confidence 0.97) are written, the scanned statement's six rows (0.9, and ST-904 at 0.55) wait for review under the demo threshold of 0.95.

## Decisions

| Decision | Item | Reference | Document | Extracted confidence | Detail | Record | Record confidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| corrected | `fcb3587e-9e13-4e9c-aec7-590deaa984f7` | ST-904 | statement-2026-09-scanned.pdf | 0.55 | amount 1847.34 → 1874.34 | `3b92ffd3-882a-48c5-8a32-721e38ed09d4` | 1 |
| approved | `18590434-1a2d-4c39-b957-a6eab26e1ada` | ST-901 | statement-2026-09-scanned.pdf | 0.9 | as extracted | `2369010b-cc16-4511-9ceb-80875a3fae7c` | 0.9 |
| rejected | `d7484c9c-ce7e-4c3d-a936-30dd17184350` | ST-902 | statement-2026-09-scanned.pdf | 0.9 | reason "Duplicate of a movement already entered by hand" |  |  |

A record the parser wrote directly, with its lineage: ST-1108 (confidence 0.97) ← statement-2026-11.pdf, Statements, run 469f8bc2-3769-42ee-a2ee-33c4baf29931 (upload), AI parser v1.

## Steps

1. **The PDF source on the demo tenant** ([01-pdf-source.png](./01-pdf-source.png))
   - Signed in as admin@demo.local on http://demo.localhost:3000. Source `Statements` (connector `pdf`, health healthy); header: "6 items waiting for review".
   - The API's AI gateway: provider `fake`, model `recorded-fixtures` (`GET /ai/usage`).
2. **Upload results: one raw record per file** ([02-upload-results.png](./02-upload-results.png))
   - Documents held (`GET /sources/:id/documents`): statement-2026-09-scanned.pdf (1 pages, 0 with a text layer); statement-2026-10.pdf (2 pages, 2 with a text layer); statement-2026-11.pdf (1 pages, 1 with a text layer).
   - Uploading the three files again from the file drop: "0 files accepted, 3 duplicates skipped." Still 3 documents.
3. **The seed run: written and queued counts** ([03-runs.png](./03-runs.png))
   - Upload run `469f8bc2-3769-42ee-a2ee-33c4baf29931` (the seed's, through the worker's parse step): status succeeded, fetched 3 raw records, written 48, merged 0, queued for review 6, rejected 0.
   - The re-upload is the newest run: succeeded, nothing fetched.
4. **AI parser and preview** ([04-ai-parser-preview.png](./04-ai-parser-preview.png))
   - Target `transaction`, the instruction of `fixtures/demo/pdf/ai-parser.json`, threshold 0.95.
   - Preview on statement-2026-09-scanned.pdf: "6 candidates: 0 would be written, 6 would go to the review queue. Read by fake (recorded-fixtures)." The typed record count stayed 1260.
5. **Review queue of the PDF source** ([05-review-queue.png](./05-review-queue.png))
   - 6 pending items: ST-901 (90%, below_threshold, statement-2026-09-scanned.pdf); ST-902 (90%, below_threshold, statement-2026-09-scanned.pdf); ST-903 (90%, below_threshold, statement-2026-09-scanned.pdf); ST-904 (55%, below_threshold, statement-2026-09-scanned.pdf); ST-905 (90%, below_threshold, statement-2026-09-scanned.pdf); ST-906 (90%, below_threshold, statement-2026-09-scanned.pdf).
6. **A held item beside its document page** ([06-review-item-document.png](./06-review-item-document.png))
   - ST-904 from statement-2026-09-scanned.pdf: confidence 55%, reason "Why it is here: Confidence 0.55 is below the parser's threshold of 0.95.". The PDF is embedded at the page the evidence cites.
7. **Corrected and approved** ([07-corrected-and-approved.png](./07-corrected-and-approved.png))
   - ST-904: amount 1847.34 corrected to 1874.34 (scripted transposition: the model had read the printed amount), then approved; the console moved on to the next pending item.
8. **Approved as extracted** ([08-approved.png](./08-approved.png))
   - ST-901 approved without changes.
9. **Rejected with a reason** ([09-rejected.png](./09-rejected.png))
   - ST-902 rejected: "Duplicate of a movement already entered by hand".
10. **Lineage of the corrected record** ([10-lineage-drawer.png](./10-lineage-drawer.png))
   - ST-904: "From 1 raw record: statement-2026-09-scanned.pdf (PDF documents).", confidence 100%; the file link downloads the stored PDF (`/api/v1/entity-types/transaction/records/3b92ffd3-882a-48c5-8a32-721e38ed09d4/lineage/raw/db936ab7-ac1a-4c81-b211-522887cdfb7d/file`).
   - A record the parser wrote directly: ST-1108 (confidence 0.97) ← statement-2026-11.pdf, Statements, run 469f8bc2-3769-42ee-a2ee-33c4baf29931 (upload), AI parser v1.
   - Typed `transaction` records: 1260 before the decisions, 1262 after.
11. **Overview on demo.localhost** ([11-overview.png](./11-overview.png))
   - Signed in as viewer@demo.local. KPI records 1,262, equal to the typed `transaction` total from `GET /entity-types/transaction/records`, which holds the PDF records (written 48 by the seed's run, plus the approvals). Total £2,413,546.97.
12. **AI usage of the demo tenant** ([12-ai-usage.png](./12-ai-usage.png))
   - Month 2026-12: 4 calls, 14580 tokens, cost unknown (no priced call); record extraction 4 calls, 14580 tokens. Limit 2000000 tokens (platform).
13. **Tenant A's review queue** ([13-tenant-a-review-queue.png](./13-tenant-a-review-queue.png))
   - Signed in as admin@tenant-a.local on http://tenant-a.localhost:3000, the review queue filtered on the demo source's id lists nothing; the API answers 404 for the demo's source, documents, runs, review items, their documents and a record's lineage.

## Isolation checks

| Tenant | Check | Status | Outcome |
| --- | --- | --- | --- |
| tenant-a | GET /sources | 200 | 0 own sources, not the demo's |
| tenant-a | GET /review-items?status=all | 200 | 0 own items, none of the demo's |
| tenant-a | GET /ai/usage | 200 | 0 own calls, none of the demo's runs |
| tenant-a | GET /sources/a73652b3-7cf9-40d2-9ebc-179bebc47059 | 404 | not found |
| tenant-a | GET /sources/a73652b3-7cf9-40d2-9ebc-179bebc47059/documents | 404 | not found |
| tenant-a | GET /sources/a73652b3-7cf9-40d2-9ebc-179bebc47059/runs | 404 | not found |
| tenant-a | GET /review-items/fcb3587e-9e13-4e9c-aec7-590deaa984f7 | 404 | not found |
| tenant-a | GET /review-items/fcb3587e-9e13-4e9c-aec7-590deaa984f7/document | 404 | not found |
| tenant-a | GET /review-items/18590434-1a2d-4c39-b957-a6eab26e1ada | 404 | not found |
| tenant-a | GET /review-items/18590434-1a2d-4c39-b957-a6eab26e1ada/document | 404 | not found |
| tenant-a | GET /review-items/d7484c9c-ce7e-4c3d-a936-30dd17184350 | 404 | not found |
| tenant-a | GET /review-items/d7484c9c-ce7e-4c3d-a936-30dd17184350/document | 404 | not found |
| tenant-a | GET /entity-types/transaction/records/3b92ffd3-882a-48c5-8a32-721e38ed09d4/lineage | 404 | not found |
| tenant-a | POST /review-items/fcb3587e-9e13-4e9c-aec7-590deaa984f7/reject | 404 | not found |
| tenant-b | GET /sources | 200 | 0 own sources, not the demo's |
| tenant-b | GET /review-items?status=all | 200 | 0 own items, none of the demo's |
| tenant-b | GET /ai/usage | 200 | 0 own calls, none of the demo's runs |
| tenant-b | GET /sources/a73652b3-7cf9-40d2-9ebc-179bebc47059 | 404 | not found |
| tenant-b | GET /sources/a73652b3-7cf9-40d2-9ebc-179bebc47059/documents | 404 | not found |
| tenant-b | GET /sources/a73652b3-7cf9-40d2-9ebc-179bebc47059/runs | 404 | not found |
| tenant-b | GET /review-items/fcb3587e-9e13-4e9c-aec7-590deaa984f7 | 404 | not found |
| tenant-b | GET /review-items/fcb3587e-9e13-4e9c-aec7-590deaa984f7/document | 404 | not found |
| tenant-b | GET /review-items/18590434-1a2d-4c39-b957-a6eab26e1ada | 404 | not found |
| tenant-b | GET /review-items/18590434-1a2d-4c39-b957-a6eab26e1ada/document | 404 | not found |
| tenant-b | GET /review-items/d7484c9c-ce7e-4c3d-a936-30dd17184350 | 404 | not found |
| tenant-b | GET /review-items/d7484c9c-ce7e-4c3d-a936-30dd17184350/document | 404 | not found |
| tenant-b | GET /entity-types/transaction/records/3b92ffd3-882a-48c5-8a32-721e38ed09d4/lineage | 404 | not found |
| tenant-b | POST /review-items/fcb3587e-9e13-4e9c-aec7-590deaa984f7/reject | 404 | not found |

## Decisions a reviewer should know

- The statements were uploaded and parsed by `pnpm demo:seed` through the seed's equivalent of `POST /sources/:id/files` and the worker's own parse step, as the gate asks ("on the demo environment"); the gate uploads the same files again through the console to show the per-file results, and each is recognised by its content hash, so nothing new is stored.
- The seed uses the demo parser of `fixtures/demo/pdf/ai-parser.json` with the threshold raised from 0.8 to 0.95, so the scanned statement's rows are held for review and the queue is never empty.
- ST-904 is the corrected item when it is pending. When the model read its printed amount (the fake provider always does), the scripted correction transposes two digits, only to exercise the correction path; the record then carries confidence 1 as R3.21 requires.
- "Filterable by source like any other record" (section 2): the semantic layer has no source dimension yet, so the evidence for the dashboard is that the Overview's record count equals the typed record total, which includes the PDF records, and the lineage of a PDF record names its source, run, parser and file.
- The gate decides three items per run; on a used database (`--keep-data`) it needs two pending items, so a third run on the same seed needs a fresh environment.

A person reviews this folder and ticks **Gate 3 passed** in `PROGRESS.md`; the test never does.
