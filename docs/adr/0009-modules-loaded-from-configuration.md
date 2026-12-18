# ADR 0009: Modules are loaded by the host from configuration

Date: 2026-12-18
Status: Accepted

## Context

Modules (`modules/*`) contribute connectors, widget types, archetypes, pages and permissions through the `ModuleManifest` contract (Spec 01, T1.13). The lint boundary from Spec 01 (R1.5) forbids any static import from `apps/` or `packages/` into `modules/`, so the generic core cannot name a module in code. Yet the API must know the connectors a tenant may configure, and the worker must run them. Spec 02 adds the first connector modules and needs a loading mechanism now; Spec 06 planned a fuller module system.

## Decision

The host applications (`apps/api`, `apps/worker`, later `apps/web`) load modules at startup from the `TESSERA_MODULES` environment variable, a comma-separated list of package names. The core module loader in `@tessera/core` imports each name dynamically (`await import(name)`), takes its `manifest` export (or default export), validates it with `assertValidModuleManifest`, and hands its contributions to the registries the host owns (connectors, widget types, permissions). The host applications list the module packages they may load as ordinary workspace dependencies so the names resolve; dependency-cruiser only analyses static import statements, so the boundary rule stays enforceable and meaningful: no core file can depend on a module's types or behaviour.

The default `TESSERA_MODULES` in `.env.example` names the core BI module and the three Spec 02 connector modules. A tenant-level enable and disable of modules, a marketplace and loading of customer modules are Spec 06.

## Consequences

- Adding a connector is a new package plus a name in configuration; no core file changes.
- The web application cannot use dynamic imports for React components in the same way without bundler configuration; the portal registers widget types from `@tessera/widgets` directly until Spec 06 (recorded in the Spec 01 change log for T1.14).
- A misspelled module name fails startup loudly, which is the intended behaviour.
- Because manifests are validated at load time, a module that registers a duplicate connector key or permission stops the host from starting; this is caught by the module's own tests before it is ever listed.
