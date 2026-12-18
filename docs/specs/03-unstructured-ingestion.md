# Spec 03: Unstructured ingestion and the AI gateway

Status: Approved
Owner: Product owner
Approved on: 2026-12-18 (the product owner asked to start development with the proposed defaults and a Groq provider for testing)
Architecture sections: Connector and parser framework (PDF connector, AI extraction parser); AI-assisted configuration (provider abstraction, guardrails); Core data model (parsers kind `ai`, records confidence); MVP build order (increment 3). ADRs 0006, 0010.

## 1. Goal

When this increment is done a tenant administrator can add PDF documents as a source (uploaded by hand, later from a watched storage folder), assign an AI extraction parser that turns each document into typed records of an existing entity type, and see those records aggregate with records from sheets, APIs and databases through the same semantic layer. Every AI call goes through one gateway with per-tenant limits and cost logging. Records the model is not confident about wait in a review queue instead of reaching dashboards. The demo shows a PDF becoming rows on a dashboard next to rows from the live sources.

The increment is split into a **demo track** (T3.1 to T3.6), selected by the product owner on 2026-12-18 for the demo, and **after the demo** tasks (T3.7 onwards).

## 2. Gate

On the demo environment: tenant `demo` has a PDF source with an AI extraction parser targeting the `transaction` entity type. Uploading the three fixture PDFs (`fixtures/demo/pdf/*.pdf`: a one-page statement with a table, a two-page statement whose table continues across pages, a scanned statement) creates one raw record per file and a run whose candidate records are either written with their confidence or queued for review. An administrator approves one queued record and corrects and approves another; both reach the record store with lineage to the document. The Overview dashboard's totals include the PDF records, filterable by source like any other record. The gateway's usage page shows each call with tokens and cost. Tenant B sees none of it. (The increment gate in `PROGRESS.md`: "PDF-extracted records and sheet records aggregate together in one report.")

## 3. Scope

In scope (demo track):

- `@tessera/ai`: the AI gateway (ADR 0010) with an Anthropic provider (production default), a Groq provider (for the product owner's testing) and a fake provider for automated tests, usage logging and per-tenant limits.
- PDF connector module: upload one or more PDFs to a PDF source; one raw record per file with the file in object storage.
- AI extraction parser (parser kind `ai`): prompt template plus target entity type; candidates with confidence and evidence; the shared write pipeline.
- Review queue: low-confidence or invalid candidates held for approval, correction or rejection.
- Admin screens for the above and for AI usage.
- Demo seed and fixtures; Spec 03 gate run.

Out of scope (and where it is covered instead):

- Watched storage folder for PDFs (T3.7, same mechanism as T2.14).
- Documents over 600 pages or 32 MB, splitting (T3.8).
- Gmail and WhatsApp sources (T3.9, T3.10; ADR needed for each external service).
- Webhook and file-drop triggers for any source (T3.11).
- AI-generated configuration (Spec 06); AI mapping suggestion (Spec 06, T6.4).

## 4. Requirements

### 4.1 AI gateway

- R3.1 The platform shall reach a model only through `AiGateway` (interface in `@tessera/core`, implementation in `@tessera/ai`); no other package shall import the provider SDK. A lint rule shall enforce it.
- R3.2 `AiGateway.extract` shall take a tenant context, a purpose, a document (PDF bytes or text), an instruction, and a JSON Schema for the expected output, and return the parsed output, token usage and the model's stop reason. `AiGateway.generate` shall do the same for configuration generation (used by Spec 06).
- R3.3 The gateway shall request schema-constrained output, validate the result with the caller's Zod schema, retry once with the validation errors, and then fail with a typed error naming the first problem.
- R3.4 When the model declines a request, the gateway shall return a typed refusal with its category instead of output; callers record it.
- R3.5 Every call shall write an `ai_usage` row: tenant, purpose, model, input, output, cache read and cache write tokens, cost in USD from the configured price table, duration, outcome (`ok`, `invalid_output`, `refused`, `limit_exceeded`, `error`).
- R3.6 If a tenant's month-to-date tokens exceed its limit (tenant setting `ai.monthlyTokenLimit`, platform default from `AI_DEFAULT_MONTHLY_TOKENS`), the gateway shall refuse the call before contacting the provider and record `limit_exceeded`.
- R3.7 The gateway shall never send credentials, secret configuration fields or another tenant's data; fields an entity type marks `sensitive` shall be omitted from any sample it sends.
- R3.8 With `AI_PROVIDER=fake` the gateway shall return recorded fixtures keyed by purpose and input hash, and fail a test that hits an unrecorded input.
- R3.8a `AI_PROVIDER` shall select `anthropic`, `groq` or `fake`. Each provider shall declare whether it reads PDFs natively and whether it supports strict JSON Schema output. The gateway shall send a PDF as a document to a provider that reads PDFs natively, and as locally extracted text with page markers to one that does not. It shall refuse at startup a configured model that lacks strict JSON Schema output.
- R3.8b If the provider cannot read PDFs natively and a document has pages without extractable text, the AI parser shall extract what the text pages hold, then send the document's candidates to the review queue with the reason "this AI provider cannot read scanned pages".

### 4.2 PDF source

- R3.9 A connector module `connector-pdf` shall register connector `pdf`, whose sources accept files through `POST /sources/:id/files` (multipart, one or more `.pdf`, each at most 32 MB) by a user with `sources.manage`.
- R3.10 Each accepted file shall be stored in object storage and become one immutable raw record (payload: file name, size, page count, storage key, and a short text preview from local extraction); identical content shall create no new raw record (content hash, R2.4).
- R3.11 If a file is not a readable PDF, has more than 600 pages or has no extractable content and no images, the upload shall reject that file with a one-sentence reason and accept the others.
- R3.12 An upload shall start a run (trigger `upload`) and enqueue parsing exactly like a connector run (R2.10).

### 4.3 AI extraction parser

- R3.13 A parser of kind `ai` shall hold: target entity type, an instruction written by the administrator, optional field hints (per field: description, example), and a confidence threshold between 0 and 1 (default 0.8). It is validated by a Zod schema in `@tessera/schemas` and versioned like a mapping parser.
- R3.14 When parsing a raw record, the AI parser shall send the document and ask for zero or more candidate records, each with field values in the target entity's JSON Schema, a confidence between 0 and 1, and evidence (page number and the quoted source text per field).
- R3.15 Each candidate shall pass the shared pipeline (validate, normalise, resolve references, deduplicate by natural key) and keep its confidence on the typed record and its lineage to the raw record.
- R3.16 A candidate below the parser's threshold, or one that fails validation or reference resolution, shall go to the review queue instead of the record store; the run shall count written, queued and rejected separately.
- R3.17 A parser preview shall run the AI parser on one chosen raw record without writing, showing candidates with confidence, evidence and validation results.
- R3.18 Replaying a run with an AI parser shall call the model again only for raw records whose stored extraction was made by an older parser version; otherwise it reuses the stored extraction.

### 4.4 Review queue

- R3.19 The system shall store review items per tenant under row-level security: candidate values, confidence, evidence, validation errors, source raw record, parser version, status (`pending`, `approved`, `rejected`), reviewer and time.
- R3.20 A user with `records.review` (new permission, granted to Tenant Admin and Editor) shall list pending items per source and entity type, open one beside a preview of the document page its evidence cites, edit field values, and approve or reject it with a reason.
- R3.21 When an item is approved, its (possibly corrected) values shall pass the shared pipeline and be written with confidence 1 if corrected or its original confidence if not, lineage to the raw record, and an audit row with before and after values; if validation fails the item stays pending and shows the errors.
- R3.22 Approving or rejecting shall invalidate the semantic result cache for the entity type, as any write does.

### 4.5 Admin console

- R3.23 The sources screens (R2.16) shall offer the PDF connector, a file drop for PDF sources, run results with written, queued and rejected counts, and a parser section where the administrator picks a target entity type, writes the instruction, sets field hints and the threshold, previews on a document, and saves.
- R3.24 The admin console shall show a Review queue page and a per-source count of pending items.
- R3.25 The admin console shall show AI usage per tenant (platform administrators: all tenants) by month and purpose, with tokens and cost.

### 4.6 Demo

- R3.26 The demo seed shall create a PDF source `Statements` with an AI parser on `transaction`, upload the fixture PDFs, and run them; when the configured provider has no credentials it shall skip the run with a clear message (the fake provider is never used in the demo).
- R3.27 `docs/DEMO.md` shall gain a PDF step and its fallback; `pnpm gate:03` shall run the gate with evidence in `docs/specs/evidence/03/`.

## 5. Design

### 5.1 Packages and files

- `packages/ai` (new, ADR 0010): `src/gateway.ts` (`Gateway` over a `ModelProvider`), `src/providers/anthropic.ts`, `src/providers/groq.ts`, `src/providers/fake.ts` (fixtures in `packages/ai/fixtures/*.json`), `src/strict-schema.ts` (JSON Schema to the strict shape both providers accept), `src/pdf-text.ts` (page text with `unpdf` for providers without native PDF), `src/prices.ts` (price table keyed by provider and model, USD per million tokens, from `AI_PRICES` JSON or built-in defaults: `anthropic/claude-opus-5-5` input 4, output 20, cache read 0.2; Groq prices supplied in `AI_PRICES`), `src/limits.ts`. Depends on `@anthropic-ai/sdk`, `groq-sdk`, `unpdf`, `@tessera/core`, `@tessera/schemas`.
- `packages/core/src/ai.ts`: `AiGateway`, `AiRequest`, `AiResult`, `AiRefusal`, `AiOutputInvalid`, `AiLimitExceeded`.
- `packages/schemas/src/ai-parser.ts`: `aiParserSchema`; `entityTypeJsonSchema(entityType)` producing the per-record JSON Schema.
- `packages/db/migrations/0010_ai_usage.sql`: `ai_usage`. `0011_review_queue.sql`: `review_items`; `parsers.kind` already allows `ai`; `records.confidence` exists.
- `modules/connector-pdf`: manifest, `pdf` connector (no `fetch` beyond files already uploaded; `test` reports storage reachability), local preview extraction with `unpdf`.
- `apps/api/src/sources/files.controller.ts`; `apps/api/src/review/*`; `apps/api/src/ai-usage/*`.
- `apps/worker/src/parsers/ai-parser.ts`: the `ai` parser behind the existing parser factory.
- `apps/web/app/admin/review/**`, `apps/web/app/admin/ai-usage/**`, PDF parts of `components/admin/sources/**`.
- `fixtures/demo/pdf/*.pdf` with their recorded fake-provider outputs.

### 5.2 Key interfaces

```ts
// packages/core/src/ai.ts
export interface AiRequest<T> {
  purpose: 'extract_records' | 'generate_config' | 'suggest_mapping';
  instruction: string;
  document?: { kind: 'pdf'; bytes: Uint8Array } | { kind: 'text'; text: string };
  context?: string; // samples and definitions, already redacted
  output: z.ZodType<T>; // validated after the provider's schema constraint
  outputJsonSchema: Record<string, unknown>;
  effort?: 'low' | 'medium' | 'high';
}
export interface AiResult<T> {
  output: T;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    costUsd: number;
  };
  model: string;
}
export interface AiGateway {
  run<T>(ctx: TenantContext, request: AiRequest<T>): Promise<AiResult<T>>; // throws AiRefusal | AiOutputInvalid | AiLimitExceeded
}
```

AI parser definition (stored in `parsers.definition`, kind `ai`):

```json
{
  "kind": "ai",
  "entityType": "transaction",
  "instruction": "Each row of the statement table is one movement. Ignore opening and closing balance rows.",
  "fieldHints": { "occurred_at": { "description": "Date column of the row" } },
  "confidenceThreshold": 0.8
}
```

Extraction output schema: `{ records: [{ fields: <entity JSON Schema>, confidence: number, evidence: [{ field, page, text }] }] }`.

Tables: `ai_usage (id, tenant_id, purpose, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd numeric(12,6), duration_ms, outcome, run_id null, created_at)`; `review_items (id, tenant_id, source_id, run_id, raw_record_id, parser_id, parser_version, entity_type_id, values jsonb, confidence real, evidence jsonb, errors jsonb, status, reviewed_by, reviewed_at, reason, record_id null, created_at)`. Both RLS in the same migration with isolation tests.

Events: `review.item_queued`, `review.item_resolved`. Permission: `records.review`.

### 5.3 Routes

| Route                                                                            | Permission                                            | Behaviour                                                               |
| -------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `POST /sources/:id/files`                                                        | `sources.manage`                                      | Multipart PDF upload to a `pdf` source; per-file result; starts a run   |
| `POST /sources/:id/parser/preview`                                               | `sources.manage`                                      | Existing route; for kind `ai` takes `{ rawRecordId }`                   |
| `GET /review?sourceId=&entityType=&status=`                                      | `records.review`                                      | Review items, newest first                                              |
| `GET /review/:id`, `GET /review/:id/document?page=`                              | `records.review`                                      | One item; the cited page rendered as an image for the side-by-side view |
| `POST /review/:id/approve` `{ values? }`, `POST /review/:id/reject` `{ reason }` | `records.review`                                      | Resolve an item (R3.21)                                                 |
| `GET /ai/usage?month=`                                                           | `audit.view` (tenant), platform admin for all tenants | Usage by purpose with totals                                            |

## 6. Tasks

### Demo track (in this order; parallel where marked)

- [x] T3.1 `@tessera/ai` gateway with Anthropic, Groq and fake providers, `AiGateway` in core, migration 0010 `ai_usage`, price table, limits, lint rule for the SDK imports. (R3.1 to R3.8b) Tests: provider request shapes asserted against mocked SDK clients (document block for Anthropic, page-marked text and strict `json_schema` for Groq); strict-schema conversion table tests; contract tests per real provider that run only when its key is set; fake provider round trip; schema retry then typed failure; refusal mapping; limit refusal before any call; usage row per outcome; isolation test for `ai_usage`; lint fixture.
- [x] T3.2 PDF connector module and file upload route; raw record per file; preview text; rejection reasons. (R3.9 to R3.12) Tests: upload of the three fixtures; duplicate file creates nothing; bad file rejected with reason while others land; run created. (parallel with T3.1)
- [x] T3.3 AI extraction parser in the worker and `aiParserSchema`; confidence on records; preview; replay reuse. (R3.13 to R3.18) Tests: fake-provider extraction of each fixture with the expected candidates; threshold split; evidence stored; replay does not call the gateway again for the same parser version. (after T3.1, T3.2)
- [x] T3.4 Review queue: migration 0011, API, approve with correction, reject, audit, cache invalidation. (R3.19 to R3.22) Tests: isolation; approve writes with lineage and audit; corrected values get confidence 1; invalid correction stays pending; permission refusal without `records.review`. (after T3.3)
- [x] T3.5 Admin screens: PDF source and parser section, review queue with document page beside the form, AI usage page. (R3.23 to R3.25) Tests: unit tests for the review form helpers; e2e `e2e/pdf-review.spec.ts` with the fake provider. (after T3.4)
- [x] T3.6 Demo seed, `docs/DEMO.md` PDF step, `pnpm gate:03` with evidence. (R3.26, R3.27) Tests: seed idempotence with the fake provider; gate spec. A person ticks the gate.

### After the demo (planned, in order)

- [ ] T3.7 PDFs from a watched object-storage prefix (shares T2.14's mechanism).
- [ ] T3.8 Large documents: split by page ranges, merge candidates, progress per part.
- [ ] T3.9 Gmail source (ADR for the OAuth app and data handling), each message one raw record, AI parser.
- [ ] T3.10 WhatsApp source (ADR), same shape.
- [ ] T3.11 Webhook and file-drop triggers for any source (`handleEvent` on the connector contract).
- [ ] T3.12 Review queue bulk actions and reviewer assignment.
- [ ] T3.13 Scanned pages for providers without native PDF: render pages to images for a vision model.

## 7. Test plan

Gate scenario as in section 2, run by `pnpm gate:03` with the real provider when credentials are present (evidence states which provider ran) and with the fake provider in CI. Fixtures: three PDFs written for the demo (no real customer documents), each with a recorded fake output and, for the scanned one, at least one candidate below the threshold so the queue is never empty.

## 8. Open questions

- [x] Confidence threshold default: 0.8 per parser, editable (proposed default adopted 2026-12-18).
- [ ] Model credentials for the demo machine: the product owner sets `AI_PROVIDER=groq` with `GROQ_API_KEY` in `.env` for testing, or signs in with `ant auth login` / sets `ANTHROPIC_API_KEY` for Claude; agents never handle the key. (Product owner, before T3.6)
- [x] Default monthly token limit per tenant: 2,000,000 tokens (proposed default adopted 2026-12-18).

## 9. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | By    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 2026-12-18 | Created from `docs/ARCHITECTURE.md` and ADR 0006. Demo track T3.1 to T3.6 holds the features the product owner selected for the demo (AI gateway, PDF extraction, review queue); the PDF approach (document sent to the model, no local table extraction) is recorded in ADR 0010.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Agent |
| 2026-12-18 | Approved by the product owner with a Groq provider for testing: R3.8a and R3.8b added, T3.1 and the design list Anthropic, Groq and fake providers, T3.13 added for scanned pages on providers without native PDF; ADR 0010 accepted with the provider section. Open-question defaults adopted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Agent |
| 2026-12-18 | T3.2 (agent-added): the connector contract gains an optional `files` capability (`extensions`, `maxBytes`, `inspect`) so `POST /sources/:id/files` serves any connector that declares it and `apps/` never imports `connector-pdf`. Files are stored at `tenants/<tenant>/sources/<source>/files/<sha256>.pdf`; the content hash is the SHA-256 of the bytes, `external_id` the file name, and the payload `{fileName, contentType, size, contentHash, storageKey, pageCount, pagesWithText, textLength, imageCount, textPreview}` (`pagesWithText < pageCount` marks scanned pages). Rejected files are listed with a reason; when every file is refused no run starts (`runId: null`). Oversized files are counted by a bounded multer storage engine; at most 20 files per request. With no parser or nothing new the run ends `succeeded`; otherwise `upload.parse` is queued. Audit `sources.files_upload`, event `sources.files_received`. Fixtures come from `pnpm demo:pdfs` (deterministic); the scanned page has a smudge over one amount. Follow-up for T3.3: `upload.parse` does not yet update source health.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Agent |
| 2026-12-18 | T3.1 (agent-added): `AiGateway.run` is one operation for every purpose (extract and generate are purposes, not methods). Interface changes from section 5.2: the gateway exposes `provider`, `model`, `nativePdf`; `AiRequest` gains `outputName`, `runId` and an optional `outputJsonSchema` derived from the Zod schema; `AiResult` gains `provider`, `stopReason`, `attempts`, `durationMs` and `pdfText` (page count and unreadable pages when a PDF went as text, for R3.8b); `costUsd` is nullable (unknown, never zero); `AiProviderError` added. Strict schema: all properties required, `additionalProperties: false`, optional values as null unions, validation keywords moved into descriptions, open maps refused; nulls dropped before Zod validates. The retry is a fresh single user turn quoting the previous output and problems. One `ai_usage` row per call with tokens summed over attempts plus `provider`, `attempts`, `detail`; append-only for the app role, no audit row. The limit counts all token kinds since the start of the UTC month; tenant setting `settings.ai.monthlyTokenLimit`. Anthropic streams with `finalMessage()`, beta `server-side-fallback-2026-07-01` with `fallbacks: "default"`, `max_tokens` 64000, client created on first call. Groq: empty completion or `finish_reason: length` is an error; `reasoning_effort` follows effort on gpt-oss models; Groq prices only from `AI_PRICES`. Unset `AI_PROVIDER` means `anthropic`. Requests carrying encrypted tokens or the mask are refused (R3.7); fields gain an optional `sensitive` flag. Open for T3.5: platform-wide usage needs a `SECURITY DEFINER` read. | Agent |
| 2026-12-18 | T3.3 (agent-added): `aiParserSchema` is strict with `fieldHints` per field; `parserDefinitionSchema` covers mapping and ai. The output schema is built from the entity type's fields (attachments excluded): every field optional, money `{amount, currency?}` and quantity `{value, unit?}` as decimal strings, references as natural-key text, each record with `confidence` and `evidence [{field, page, text}]`. The instruction is a fixed preamble plus the administrator's text, so fake fixtures key on instruction and PDF. The shared parser lives in `@tessera/parser-sdk` (now depending on `@tessera/core`). Model calls happen before the write transaction; writes are one transaction. Candidates below the threshold, failing validation or reference resolution, or from a document with unreadable pages (every candidate of that document under R3.8b, since a text-only provider never sees the scanned page) are held in `connector_runs.metadata.heldCandidates` (shape `HeldCandidate`) with `metadata.queued` until T3.4. Extractions are stored per parser version in `metadata.aiExtractions` and reused on replay. A refusal, invalid output, limit or provider error fails the run and writes nothing. `upload.parse` and replays set source health. Saving an AI parser returns `preview: null`; a parser cannot change kind; preview takes an AI definition or `{ rawRecordId }`. Demo parser in `fixtures/demo/pdf/ai-parser.json`; fixtures from `pnpm ai:fixtures demo` (confidence 0.97 printed, 0.9 scanned, 0.55 smudged ST-904). Web types for the parser union are left to T3.5.                                              | Agent |
| 2026-12-18 | T3.4 (agent-added): routes are `/review-items` (list, `counts`, detail, `document`, `approve`, `reject`) rather than section 5.3's `/review`; `GET /review-items/:id/document` serves the stored PDF inline (gated by `records.review` and the entity type's read permission) and the web viewer opens it at `#page=n`; the list defaults to pending and hides unreadable entity types. `review_items` holds values as extracted, confidence, evidence, page, reason, errors, status, decision fields and `record_id` (no foreign key, since `records` is partitioned); unique on (tenant, raw record, parser, version, index) whatever the status, so a same-version replay queues nothing and a decision stands; a new parser version queues its own items (superseding older pending items is T3.12). No DELETE for the app role. `parseWithAi` queues items in the parse transaction and publishes `review.item_queued`; run metadata keeps `queued` and `reviewItemsCreated`, and drops `heldCandidates`. `records.review` is core, held by Tenant Admin and Editor (new tenants by default role permissions, existing system roles by 0011); AI actors can never decide. Approval goes through `writeReviewedCandidate` and the shared pipeline's `prepareCandidate`; a failed approval writes nothing; corrected values (canonically different) get confidence 1, unchanged keep the extracted confidence; one transaction writes the record with lineage, audit `review.approve`/`review.reject`, and events; the commit bumps the entity type's semantic cache version.                                                                                     | Agent |
| 2026-12-18 | T3.5 (agent-added): `GET /ai/usage?month=YYYY-MM` needs `audit.view` (section 5.3; no new permission) and returns totals (`costUsd` null when nothing was priced, `unpricedCalls`), breakdowns by purpose, outcome and provider/model, the 50 newest calls, and the limit with its source. `GET /platform/ai-usage` (platform only) reads each tenant inside its own `tenantScope`, so no SECURITY DEFINER read or migration was needed. `ConnectorView` gains `files` (extensions, maxBytes, maxFiles) so the console shows a file drop without naming a connector; `GET /sources/:id/documents` lists stored documents for the preview picker. File sources have no Schedule section or Run now; their parser section is the AI editor; runs show a Queued column. The review detail embeds the PDF with `<object>` at `#page=n` with page buttons and a download fallback; approve sends `values` only when canonically changed; a 400 maps issues onto fields; after a decision the next pending item opens. Playwright's api and worker run with `AI_PROVIDER=fake` unless `E2E_AI_PROVIDER` is set; at merge this replaced T6.6's duplicate setting, and T6.6's "Suggest a mapping" stayed on the mapping section.                                                                                                                                                                                                                                                                                                                                                                                                                                             | Agent |
| 2026-12-18 | T3.6 (agent-added): the demo PDF source is `Statements` with `fixtures/demo/pdf/ai-parser.json` at threshold 0.95 (fixture unchanged), so the scanned statement's rows are queued. The seed uploads through its own copy of the upload path (`files.inspect`, storage under the content hash, audit `sources.files_upload`, event `sources.files_received`) and parses through the worker's parse job with the gateway from `.env`; reruns upload only new content and re-parse only an upload run that never succeeded. It uses whatever `AI_PROVIDER` names (narrowing R3.26: `fake` is allowed); when the provider cannot run, the statements stay stored, the run is failed with the reason and the rest of the seed completes. `pnpm gate:03` treats an unset `AI_PROVIDER` as `fake` and passes it to Playwright as `E2E_AI_PROVIDER`; with a real provider the assertions are lower bounds. The gate corrects ST-904, approves one item as extracted and rejects one. At the gate run, lineage was fixed to name a multi-file upload's file from `metadata.files` by storage key (it showed the content hash). Section 2's "filterable by source" is not shown: the semantic layer has no source dimension (open question).                                                                                                                                                                                                                                                                                                                                                                                                                                   | Agent |
