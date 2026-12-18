# ADR 0011: A generated module index lets the web app render module widgets

Date: 2026-12-18
Status: Proposed (with Spec 06; accepted when the product owner approves Spec 06)

## Context

ADR 0009 loads modules in the API and the worker with dynamic imports named by `TESSERA_MODULES`. The web app cannot do the same for React components: Next.js must see every component at build time, and the boundary rule (Spec 01, R1.5) forbids any static import from `apps/` or `packages/` into `modules/`. Until now the portal registered only the core widgets from `@tessera/widgets` (Spec 01 change log, T1.14). Spec 06 ships the first customer module with its own widget type and page, so the web app needs a way to include module widgets without core code naming a module.

## Decision

`pnpm modules:gen` (run by `pnpm dev`, `pnpm build`, `pnpm demo` and the e2e global setup) reads `TESSERA_MODULES` and writes `apps/web/generated/modules.ts`, which imports each listed module's web entry (`<package>/web`, optional) and exports one array of manifests. The file is generated, git-ignored and carries a header saying so. Dependency-cruiser allows imports into `modules/` from that one generated path and nowhere else in `apps/` or `packages/`; a fixture test proves a hand-written import elsewhere still fails lint.

The portal and the page builder take widget types from the generated index plus the core registry, filtered by the tenant's enabled modules (Spec 06, R6.2). A module's server-only contributions (connectors, permissions, jobs) stay on the ADR 0009 path.

## Consequences

- Adding a module with widgets needs no change to `apps/web` source, only configuration and a regeneration.
- A module listed in `TESSERA_MODULES` but missing from the build fails the build loudly.
- Customer modules are still compiled into the one deployment (ADR 0003); per-tenant enablement only hides or shows them.
