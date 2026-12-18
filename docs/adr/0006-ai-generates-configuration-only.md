# 0006. AI produces validated configuration, never code

Status: Accepted, 2026-12-18

## Context

The product vision asks for AI-assisted creation of dashboards, pages and reports, validated and approved before publishing, and states that AI should generate controlled configurations rather than unrestricted production code.

## Decision

AI is used in two places: extraction of unstructured source content into candidate records against an entity's JSON Schema, and generation of configuration objects (entity schemas, parser mappings, metrics, pages) from an administrator's description. Every generated object is validated by the same Zod schema a human-made object must pass, previewed on tenant data, and queued for approval. Only an approved version can be published. Generated configuration cannot grant permissions, enable modules or change schedules. One AI gateway service wraps the provider SDK with per-tenant limits, cost logging and redaction; Claude through the Anthropic SDK is the default provider.

## Consequences

- The renderer and the ingestion engine only ever execute configuration, so generated output cannot escape the sandbox they define.
- Low-confidence extraction results go to a review queue instead of the record store.
- Prompts and outputs are stored with the resulting configuration version for audit.
- Switching or adding a model provider touches only the gateway.
