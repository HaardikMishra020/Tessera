# Architecture decision records

One file per decision that shapes the system. A record is never edited after acceptance; a later decision that changes it gets a new file that names the one it supersedes.

Format: `NNNN-short-title.md` with the sections Status, Context, Decision, Consequences. Keep each under a page.

| ADR                                                          | Decision                                                                       | Status                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------------------- |
| [0001](0001-modular-monolith-with-workers.md)                | Modular monolith with separate API and worker processes                        | Accepted 2026-12-18                |
| [0002](0002-shared-postgres-with-row-level-security.md)      | One shared Postgres database with row-level security                           | Accepted 2026-12-18                |
| [0003](0003-in-repo-modules.md)                              | Customer modules are in-repo packages, not runtime plug-ins                    | Accepted 2026-12-18                |
| [0004](0004-jsonb-record-store-behind-dialect.md)            | JSONB record store behind a repository and dialect interface                   | Accepted 2026-12-18                |
| [0005](0005-typescript-stack.md)                             | Next.js, NestJS, Drizzle, BullMQ, Zod, pnpm and Turborepo                      | Accepted 2026-12-18                |
| [0006](0006-ai-generates-configuration-only.md)              | AI produces validated configuration, never code                                | Accepted 2026-12-18                |
| [0007](0007-google-sheets-link-based-access.md)              | Google Sheets connector reads a pasted link via service account or public link | Accepted 2026-12-18                |
| [0008](0008-optional-archetypes.md)                          | Four optional archetypes; all entity types tenant-defined                      | Accepted 2026-12-18                |
| [0009](0009-modules-loaded-from-configuration.md)            | Modules are loaded by the host from configuration                              | Accepted 2026-12-18                |
| [0010](0010-ai-gateway-native-pdf-and-structured-outputs.md) | AI gateway with native PDF input and structured outputs                        | Proposed 2026-12-18 (with Spec 03) |
| [0011](0011-generated-module-index-for-the-web-app.md)       | A generated module index lets the web app render module widgets                | Proposed 2026-12-18 (with Spec 06) |
