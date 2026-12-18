# 0008. Four optional archetypes; all entity types tenant-defined

Status: Accepted, 2026-12-18

## Context

A fully tenant-defined model keeps the core generic but gives the platform nothing to ship default parsers, metrics or widgets against. A fixed canonical model would reintroduce domain concepts into the core.

## Decision

The platform defines four optional archetypes with a few conventional fields: Party (people and organisations), Item (products and services), Transaction (anything with a date, an amount and parties), Document (a source file or message). A tenant may base an entity type on an archetype, extend it, or define an entity type from scratch. Archetypes carry no behaviour; they only allow the core BI module to ship defaults that work across tenants who adopt them.

## Consequences

- The core still contains no business nouns; archetypes are structural shapes, not domain entities.
- Default dashboards and parsers can target archetype fields.
- A tenant who ignores archetypes loses nothing except those defaults.
