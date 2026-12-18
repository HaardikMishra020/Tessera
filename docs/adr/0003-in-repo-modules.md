# 0003. Customer modules are in-repo packages, not runtime plug-ins

Status: Accepted, 2026-12-18

## Context

The product vision asks for customer-specific modules without separate codebases and for controlled extension points. For the foreseeable future the internal team writes every module. Dynamically loaded third-party code would require sandboxing, a plug-in API surface and an operational story that no current customer needs.

## Decision

A module is a folder under `modules/` with a manifest declaring its contributions: entity types, parsers, connectors, widget types, pages, menus, permissions, API routes, jobs, migrations and event handlers. All modules compile and deploy with the platform; a tenant sees only the modules enabled for it. Modules depend on `packages/` only, never on each other. Configuration is tried before a module is written.

## Consequences

- One deployment and test suite; type-checked module contracts.
- No sandboxing problem and no plug-in versioning problem.
- If external developers ever extend Tessera, the manifest is the boundary to expose; nothing in this decision prevents that.
- A customer module that needs to talk to another module must do so through platform events or the semantic layer.
