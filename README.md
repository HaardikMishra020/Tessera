# Tessera

Tessera is a generic, configurable, multi-tenant data intelligence platform. One codebase serves every customer: each gets their own subdomain, users, data, dashboards, menus and optional modules, all driven by configuration rather than custom code.

Status: increment 1 in progress. The monorepo is scaffolded; see `PROGRESS.md` for the next task.

## Where to look

| Need                                      | Document                 |
| ----------------------------------------- | ------------------------ |
| What is being built and why               | `docs/PRODUCT_VISION.md` |
| How it is designed                        | `docs/ARCHITECTURE.md`   |
| Rules every contributor and agent follows | `docs/CONSTITUTION.md`   |
| Why each major decision was made          | `docs/adr/`              |
| What to build next, in detail             | `docs/specs/`            |
| How far along the work is                 | `PROGRESS.md`            |
| Shared vocabulary                         | `docs/GLOSSARY.md`       |
| Instructions for coding agents            | `CLAUDE.md`              |

## Working with a coding agent

Point the agent at this folder. `CLAUDE.md` tells it to read `PROGRESS.md`, pick the next task from the active spec, follow the constitution, and update the tracker when done. Review the spec before letting the agent implement it; most drift enters when an under-specified task is filled in by guesswork.

## Development

Requires Node 22 or newer, pnpm 11 and Docker. Run `pnpm install`, copy `.env.example` to `.env` (change the `*_PORT` values there if Postgres, Redis or MinIO ports are already in use on your machine), then `pnpm dev` to bring up Postgres, Redis and MinIO in Docker and start web (port 3000), API (port 4000) and worker. `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:e2e` are the checks CI runs. `pnpm demo` brings up a populated `demo` tenant with dashboards for a presentation; the script is `docs/DEMO.md`. `pnpm gate:01` and `pnpm gate:02` run the increment gates on a fresh local environment and write the evidence a reviewer ticks the gate on into `docs/specs/evidence/<nn>/`.
