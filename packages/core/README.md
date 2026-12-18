# @tessera/core

Tenant context, permission registry, domain errors, audit writer interface and domain events with an outbox. Depends on nothing else in the repository; `@tessera/db` provides the Postgres implementations of `AuditWriter` and `OutboxStore`.

- `createTenantContext` / `systemContext`: who is acting on which tenant, with permissions and a correlation id. The first argument of every function that touches tenant data.
- `PermissionRegistry`: core and modules register `area.action` keys at startup; `require(ctx, key)` throws `ForbiddenError`; checking an unregistered key throws `InvariantError`. `CORE_PERMISSIONS` and `SYSTEM_ROLE_PERMISSIONS` seed the defaults.
- `AuditWriter`: append-only, written inside the same transaction as the change it records.
- `EventBus` + `OutboxStore`: `publish` appends to the outbox inside the producer's transaction; the worker's `drain` claims unpublished rows and dispatches them to subscribers, retrying failures on the next cycle. Modules subscribe to events instead of calling each other (ADR 0001).

## Secrets at rest (`src/secrets.ts`, Spec 02 R2.6)

`SecretBox.fromEnv()` reads `TESSERA_MASTER_KEY` (32 random bytes, base64) and throws `InvariantError` when it is missing or the wrong length. `encrypt(plaintext)` returns a self-describing token `enc:v1:<iv>:<tag>:<ciphertext>` (AES-256-GCM, base64url parts); `decrypt(token)` throws `ValidationError` on a malformed, tampered or foreign-key token without attaching the cause; `isEncrypted(value)` recognises a token. Helpers over configuration documents with dotted paths: `encryptFields`, `decryptFields`, `maskFields` (replaces values with `MASKED`, `••••••••`) and `restoreMaskedFields(incoming, stored, paths)` (a client sending the mask back keeps the stored ciphertext). The API encrypts a data source's `secretFields` before insert and masks them on every read; only the worker decrypts, for the duration of a run. Per-tenant data keys wrapped by the master key arrive with T2.12; the `v1` token prefix is what makes that migration possible without touching rows.

## AI gateway contract (`src/ai.ts`, Spec 03 T3.1)

`AiGateway.run(ctx, request)` is the one way platform code reaches a model; `@tessera/ai` implements it (ADR 0010). Typed failures: `AiRefusal` (with the provider's `category`), `AiOutputInvalid` (names the first schema problem), `AiLimitExceeded` (monthly allowance reached, provider not contacted) and `AiProviderError` (`retryable` for rate limits and outages). `AiUsageStore` is where the gateway records usage and reads the allowance (`PgAiUsageStore` in `@tessera/db`, `InMemoryAiUsageStore` for tests). `redactSensitive(values, fields)` drops the fields an entity type marks `sensitive` before samples reach a model (R3.7).
