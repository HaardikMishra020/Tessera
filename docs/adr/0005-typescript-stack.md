# 0005. Next.js, NestJS, Drizzle, BullMQ, Zod, pnpm and Turborepo

Status: Accepted, 2026-12-18

## Context

The product owner chose a JavaScript stack with Next.js for the frontend and NestJS for the backend. The remaining choices had to fit a configuration-driven, multi-tenant system where the same validation runs in the browser, the API and the AI pipeline, and where the query compiler needs close control of SQL.

## Decision

- Next.js App Router with middleware for subdomain tenant resolution; one application for portal and admin console.
- NestJS for API and worker, using its module system to mirror the Tessera module architecture.
- PostgreSQL 16 with Drizzle ORM and plain SQL migrations, so generated SQL is explicit and row-level security policies live in migrations.
- BullMQ on Redis for queues, repeatable schedules and retries; Redis also for tenant lookup cache, query result cache and rate limits.
- Zod as the single schema language; TypeScript types are inferred from schemas and JSON Schema is generated from them for the AI pipeline.
- S3-compatible object storage (MinIO locally).
- Auth.js for authentication, Recharts behind the widget registry, OpenTelemetry for observability.
- pnpm workspaces with Turborepo; Vitest, Testcontainers and Playwright for tests.

## Consequences

- One language and one type system across the whole platform.
- Any library in this list can be swapped behind its package boundary; the public interfaces of `packages/` are the contract, not the libraries.
- A new framework, store or external service requires a new ADR.
