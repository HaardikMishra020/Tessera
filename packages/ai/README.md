# @tessera/ai

The AI gateway (Spec 03, T3.1; ADR 0006 and ADR 0010). The only package allowed to import a model provider SDK (`@anthropic-ai/sdk`, `groq-sdk`); ESLint's `no-restricted-imports` rule enforces it everywhere else. Feature code depends on the `AiGateway` interface from `@tessera/core` and receives this implementation by injection (`AI_GATEWAY` in `apps/api/src/ai/ai.module.ts` and `apps/worker/src/worker.module.ts`).

## One operation

```ts
const result = await gateway.run(ctx, {
  purpose: 'extract_records', // or 'generate_config', 'suggest_mapping'
  instruction: 'Each row of the table is one movement.',
  document: { kind: 'pdf', bytes }, // or { kind: 'text', text }
  context: redactedSamples, // optional, already passed through redactSensitive()
  output: zodSchema, // validated after decoding
  outputJsonSchema, // optional; derived from `output` when omitted
  runId, // optional, recorded on the usage row
});
// result: { output, usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd },
//           provider, model, stopReason, attempts, durationMs, pdfText? }
```

What `run` does, in order:

1. Refuses a request whose instruction or context carries an encrypted secret token or the read-side mask (R3.7), and a PDF over 32 MB.
2. Reads the tenant's month-to-date tokens and limit (`ai.monthlyTokenLimit` tenant setting, else `AI_DEFAULT_MONTHLY_TOKENS`, default 2,000,000). At or over the limit it records `limit_exceeded` and throws `AiLimitExceeded` without contacting the provider (R3.6).
3. Converts the output JSON Schema to the strict shape (`src/strict-schema.ts`): every property required, `additionalProperties: false`, optional values as unions with `null`, validation-only keywords moved into descriptions. An open map (`additionalProperties` with a schema) is refused: strict decoding cannot express it.
4. Adapts the document to the provider: a PDF goes as a document block to a provider with native PDF input (Anthropic, fake); otherwise its text is extracted locally with `unpdf`, one block per page behind `--- page N ---`, and pages without text are reported in `result.pdfText.unreadablePages` so the AI parser can route the document to review (R3.8b).
5. Calls the provider; drops the nulls the strict schema forced back to absent keys (against the original schema); validates with the caller's Zod schema. On failure it retries once in a fresh single user turn that quotes the previous output and the problems, then throws `AiOutputInvalid` naming the first problem (R3.3).
6. A refusal throws `AiRefusal` with the provider's category (R3.4); provider failures throw `AiProviderError` (`retryable` for rate limits, overload and connection errors).
7. Writes exactly one `ai_usage` row per call (tokens summed over attempts, cost, duration, attempts, outcome `ok`, `invalid_output`, `refused`, `limit_exceeded` or `error`, and a short secret-free detail) (R3.5).

## Providers (`AI_PROVIDER`)

| Provider    | SDK                 | Model setting                               | PDF                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | ------------------- | ------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anthropic` | `@anthropic-ai/sdk` | `AI_MODEL`, default `claude-opus-5-5`       | native `document` block | Default credential resolution (`ANTHROPIC_API_KEY` or an `ant auth login` profile), client created on first call. `output_config.format` json_schema, `output_config.effort` (`medium` extraction, `high` generation), streaming with `finalMessage()`, server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`). No `thinking`, sampling parameters or prefill. |
| `groq`      | `groq-sdk`          | `GROQ_MODEL`, default `openai/gpt-oss-120b` | page-marked text        | `GROQ_API_KEY`. Strict `response_format.json_schema`; models without strict support fail startup (`GROQ_STRICT_MODELS`). No streaming or tools with structured outputs. `reasoning_effort` follows the request's effort on gpt-oss models.                                                                                                                                                            |
| `fake`      | none                | `recorded-fixtures`                         | bytes (keyed by hash)   | Recorded fixtures; what every automated test uses. An unrecorded input throws `AiFixtureMissing`.                                                                                                                                                                                                                                                                                                     |

Unset `AI_PROVIDER` means `anthropic`. Prices come from `AI_PRICES` (JSON keyed `<provider>/<model>`, USD per million tokens, merged over the built-in `anthropic/claude-opus-5-5`: input 4, output 20, cache read 0.2, cache write 5); an unpriced model records `cost_usd` as null, never zero.

## Fake fixtures

A fixture is keyed by purpose and `fixtureKey(...)`: SHA-256 over the purpose, the whitespace-normalised instruction and context, and the document (the PDF's byte hash, or its normalised text). The schema and the retry feedback are not part of the key. `responses[n]` answers attempt `n` (the last repeats), so a fixture can model an invalid first output and a valid retry.

```json
{
  "purpose": "extract_records",
  "key": "<fixtureKey output>",
  "note": "what this is",
  "responses": [{ "output": { "records": [] } }],
  "usage": { "inputTokens": 1200, "outputTokens": 300 }
}
```

A response is `{ "output": <json> }`, `{ "text": "<raw text>" }`, `{ "refusal": { "category": "cyber" } }` or `{ "error": "<message>" }`.

- Recorded fixtures live in `packages/ai/fixtures/*.json` (one fixture or an array per file); `AI_PROVIDER=fake` loads them (override the folder with `AI_FIXTURES_DIR`).
- In tests elsewhere, import from `@tessera/ai/testing`: `fakeFixture(input, responses, usage?)` builds a fixture from the same input the test will send, and `fakeGateway(fixtures, { store?, includeRecorded?, defaultMonthlyTokens? })` returns `{ gateway, provider, store }` (an `InMemoryAiUsageStore` unless one is passed; `provider.requests` lists what was sent).
- A fixture with `"match": "instruction"` is keyed on the purpose and the instruction only (`fixtureKey({ purpose, instruction })`) and answers whatever context comes with it; the provider tries the full-input key first. The configuration assistant's demo fixtures use it because their context is the demo tenant's configuration and sample records at the time of the request (Spec 06, T6.4; `fixtures/assistant-demo.json` lists the instructions). In tests, `fakeFixture(input, responses, usage, { match: 'instruction' })`.
- To record a new fixture for a demo document, compute its key with `fixtureKey({ purpose, instruction, context, document })` from `@tessera/ai` and write the expected output by hand or from a manual run against a real provider.
- The demo statements' extractions (`demo-statement-*.json`, T3.3) are written by `pnpm ai:fixtures demo` from the same rows `pnpm demo:pdfs` draws, with the instruction of `fixtures/demo/pdf/ai-parser.json` wrapped in the AI parser's preamble. `pnpm ai:fixtures demo --check` reports stale files; `pnpm ai:fixtures key <file.pdf> [--parser <definition.json> | --instruction "<text>"]` prints the key an AI parser's call for that PDF looks up.

## Tests

`pnpm test` runs the strict-schema tables, the gateway over the fake provider, the request shapes against mocked SDK clients and the fixture loader. `test/contract.test.ts` calls each real provider once and runs only when `ANTHROPIC_API_KEY` or `GROQ_API_KEY` is set in the environment; it is skipped otherwise.
