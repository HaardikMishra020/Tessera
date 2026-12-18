## What

One or two sentences. Spec and task: `Spec 01 / T1.x`. ADR added or changed, if any.

## Definition of done

See `docs/CONSTITUTION.md`, section 12.

- [ ] Implements the requirements named by the task and nothing beyond them
- [ ] Required tests added: isolation test for new tables, replay test for parsers, compiler test for semantic changes, schema fixtures for new config shapes, permission test for new routes
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` pass locally
- [ ] Tenant scoping, row-level security and permission checks apply to everything new
- [ ] New configuration shapes have a Zod schema in `packages/schemas`
- [ ] Docs updated where affected: spec, `docs/ARCHITECTURE.md`, ADR, `docs/GLOSSARY.md`
- [ ] `PROGRESS.md` task ticked and log line added
- [ ] No secrets, no `any`, no disabled lint rules, no skipped hooks

## How to verify

Steps a reviewer can follow locally, with the expected result.
