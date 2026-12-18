# 0001. Modular monolith with separate API and worker processes

Status: Accepted, 2026-12-18

## Context

The MVP team is small, the domain boundaries are still being discovered through pilot tenants, and the product vision requires one platform rather than per-customer applications. Separate services would add network contracts, versioning and distributed debugging before the boundaries are known.

## Decision

One NestJS codebase with strict module boundaries, deployed from one image as two process roles: an API process that serves HTTP and never runs long work, and a worker process that runs BullMQ processors. Both load the same Nest modules; controllers activate only in the API, processors only in the worker. Modules communicate through public service interfaces and an internal event bus backed by an outbox table.

## Consequences

- One test suite, one deployment, type safety across module boundaries.
- API and worker scale independently from day one.
- A hot module can later be deployed as a third process role that loads only that module; callers are unchanged because they already go through interfaces and events.
- Module boundary violations must be caught by lint (dependency-cruiser), because the compiler alone will not stop a direct import.
