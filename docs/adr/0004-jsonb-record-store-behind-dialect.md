# 0004. JSONB record store behind a repository and dialect interface

Status: Accepted, 2026-12-18

## Context

Entity types are defined per tenant at runtime, so a fixed relational schema per entity is not possible without dynamic DDL. Volume is small to start, but analytical load will grow and may outgrow Postgres for some tenants.

## Decision

Typed records are stored in one `records` table partitioned by tenant with a JSONB `data` column, indexed on tenant, entity type and the time field, with expression indexes added automatically for fields marked as dimensions. All reads go through the semantic query compiler, which targets a dialect interface. The first dialect is Postgres over JSONB. A columnar dialect (ClickHouse or DuckDB) is the planned next step, fed from the record-written event, with analytics queries routed there while Postgres keeps configuration and transactional data.

## Consequences

- No dynamic DDL; new entity types and fields are configuration changes.
- Query performance work happens in the dialect and indexes, invisible to widgets and pages.
- Replay from raw records can populate any new store and verify it by counts and hashes.
- Hand-written SQL against `records` outside the compiler is forbidden, because it would break when the dialect changes.
