# Spec 06: Customer modules and AI-assisted configuration

Status: Approved
Owner: Product owner
Approved on: 2026-12-18 (the product owner asked to start development with the proposed defaults)
Architecture sections: Module architecture and extension points (manifest, enabling per tenant, boundaries); AI-assisted configuration (configuration generation, generation pipeline, guardrails); Core data model (tenant_modules, ai_generations, config_versions source ai); MVP build order (increment 6). ADRs 0003, 0006, 0009, 0010, 0011.

## 1. Goal

When this increment is done the platform shows both halves of its philosophy, "configure it for every customer, extend it when customers need something unique". Modules are switched on and off per tenant, seeding their pages and menus as drafts; a first customer-specific module ships a widget type and a page without any change to the core. An administrator describes in plain language what they want, and the assistant proposes configuration (a mapping for a source, entity types, metrics and dimensions, a dashboard page) that is validated by the same schemas as human work, previewed on real data and placed in an approval queue; only an approved proposal becomes a draft, and publishing stays the normal human step.

The demo track (T6.1 to T6.7) holds module enablement, the sample customer module, the AI mapping suggestion, AI configuration generation and its approval queue, selected by the product owner on 2026-12-18; the rest follows after the demo (T6.8 onwards).

## 2. Gate

On the demo environment, tenant `demo`:

1. Modules page: enable `demo_insights`. Its page `variance` appears as a draft and its widget type `variance_card` appears in the builder palette; tenant `acme` (Spec 05 gate) does not see either. Publish the page; a Viewer sees period-over-period variance of `total_amount` on it. Disable the module: page and menu entry disappear from the portal; nothing else changes.
2. On the `Movements API` source, press "Suggest mapping": the assistant proposes a mapping from the source's sample rows to `transaction`; the preview shows the mapped rows; the administrator approves it and it becomes the parser draft.
3. Assistant page: ask "a dashboard of spending by counterparty region per month with the top five categories". The assistant proposes any missing metrics or dimensions and a page. The proposal shows validation results and a live preview in the builder (Spec 04); the administrator edits one widget, approves, and publishes. The page's version history shows it was created by the assistant and approved by the administrator. A proposal that asks for a permission or a module is refused by validation.

(Increment gate in `PROGRESS.md`: "a customer-specific page ships as a module without changes to the core. MVP complete.")

## 3. Scope

In scope (demo track):

- Tenant module enablement (`tenant_modules`), seeding module pages and menus as drafts, hiding a disabled module's pages, menu entries, widget types and permissions from the tenant.
- Generated module index for the web app (ADR 0011).
- Sample customer module `modules/demo-insights` with widget type `variance_card` and page `variance`.
- AI configuration generation through `AiGateway.run` (Spec 03; Anthropic, Groq or fake provider per ADR 0010) for kinds: mapping parser, entity type, metric, dimension, page.
- Approval queue (`ai_generations`) with preview, edit, approve, reject.
- Admin screens: Modules, Assistant, Approvals; "Suggest mapping" on the source mapping section.

Out of scope (and where it is covered instead):

- Module versions and upgrades per tenant (T6.8), module settings forms (T6.9).
- AI generation of menus and reports (T6.10), multi-turn refinement of a proposal (T6.11).
- Natural-language querying of data (future expansion in the vision, not MVP).
- A real pilot customer's module (needs the pilot tenants; open question in `PROGRESS.md`).

## 4. Requirements

### 4.1 Modules per tenant

- R6.1 The system shall store per tenant which modules are enabled, with version and settings, under row-level security; the platform modules (`platform_bi` and the connector modules) are enabled for every tenant and cannot be disabled.
- R6.2 The API and the web app shall offer a tenant only the contributions of its enabled modules: widget types in the builder palette and portal, pages and menu entries in the portal, permissions in the roles screen, connectors in the source picker.
- R6.3 When a module is enabled for a tenant, the system shall seed its archetypes, pages and menu entries as drafts (never published) and write an audit row; enabling twice seeds nothing new.
- R6.4 When a module is disabled, its pages and menu entries shall disappear from the portal and its widget types from the builder, while its configuration and data are kept; re-enabling restores them unchanged.
- R6.5 Enabling and disabling shall require `modules.manage` (new core permission, platform administrators and Tenant Admin) and shall never be performed by AI (ADR 0006).
- R6.6 The web app shall obtain module widget types only through the generated module index (ADR 0011); lint shall refuse any other import of `modules/` from `apps/` or `packages/`.

### 4.2 Sample customer module

- R6.7 `modules/demo-insights` shall contribute widget type `variance_card` (a metric for the current and the previous period of the page's date range, with absolute and percentage change; options: metric, comparison `previous_period` or `same_period_last_year`, format) and page `variance` using it, built only on the semantic query API.
- R6.8 The module shall pass the boundary rules: it imports only core SDK packages, and no core file changes to ship it beyond configuration (`TESSERA_MODULES`).

### 4.3 AI configuration generation

- R6.9 A user with `ai.generate` (new core permission, Tenant Admin by default) shall request a proposal by kind (`mapping`, `entity_type`, `metric`, `dimension`, `page`, or `auto` for a dashboard request that may need several) with a plain-language instruction.
- R6.10 The request context sent to the gateway shall be assembled by the platform: the tenant's existing entity types, semantic definitions, widget types with their option schemas and, for a mapping, up to 20 sample raw records of the source with sensitive fields removed (R3.7); never credentials, users, audit or another tenant's data.
- R6.11 The model's output shall be validated by the Zod schema of each proposed object (`pageSchema` with each widget's options schema, `entityTypeSchema`, `metricSchema`, `dimensionSchema`, `mappingParserSchema`) plus the semantic API's own validation of every widget query; one automatic retry with the errors, then the proposal is stored as `invalid` with the errors shown.
- R6.12 A proposal shall never contain or change permissions other than referencing existing permission keys for a page's `permission`, modules, schedules, users, roles or secrets; validation shall reject any object outside the requested kinds.
- R6.13 Every request, its context summary, the model output and the validation result shall be stored in `ai_generations` with the usage row it caused.

### 4.4 Approval queue

- R6.14 A user with `ai.approve` (new core permission, Tenant Admin by default; the requester may approve only if they hold it) shall list proposals with status `proposed`, `invalid`, `approved`, `rejected`, open one to see each object, its validation result and a preview: a page in the builder's preview (Spec 04, read-only until edited), a mapping in the parser preview on sample rows, entity types and definitions as forms with their differences from existing objects.
- R6.15 The approver shall edit a proposal before approving; the edited objects are validated again.
- R6.16 Approving shall create the objects as drafts through the same services a human uses (config draft version with `actor_type 'ai'` and the approver recorded; entity types and definitions created with audit rows naming both), in one transaction; nothing is published by approval.
- R6.17 Rejecting shall record the reason; rejected and approved proposals stay readable for audit.

### 4.5 Mapping suggestion

- R6.18 The source mapping section (R2.17) shall offer "Suggest mapping" for a source with a target entity type and at least one run with raw records; the result is a `mapping` proposal (R6.9 to R6.17) that, once approved, becomes the parser draft shown in the column table for preview and save.

## 5. Design

### 5.1 Packages and files

- `packages/db/migrations/0012_tenant_modules.sql`: `tenant_modules (tenant_id, module_key, enabled, version, settings jsonb, enabled_by, enabled_at)`; `0013_ai_generations.sql`: `ai_generations (id, tenant_id, kind, instruction, context_summary jsonb, output jsonb, validation jsonb, status, requested_by, reviewed_by, reviewed_at, reason, usage_id, created_objects jsonb, created_at)`. RLS and isolation tests with each.
- `packages/core/src/modules.ts`: `TenantModuleRegistry` (filters contributions by enabled modules); permissions `modules.manage`, `ai.generate`, `ai.approve`.
- `packages/schemas/src/ai-generation.ts`: proposal schemas per kind built from the existing object schemas.
- `apps/api/src/modules/*` (enable, disable, list), `apps/api/src/assistant/*` (generate, list, get, approve, reject).
- `scripts/modules-gen.ts` and `apps/web/generated/modules.ts` (generated, git-ignored; ADR 0011); dependency-cruiser exception for that one path with a fixture test.
- `modules/demo-insights`: `src/index.ts` (manifest), `src/web.ts` (widget component), `src/pages/variance.ts`, tests.
- `apps/web/app/admin/modules/**`, `apps/web/app/admin/assistant/**`, `apps/web/app/admin/approvals/**`; "Suggest mapping" in `components/admin/sources/source-mapping-editor.tsx`.

### 5.2 Key interfaces

```ts
export type ProposalKind = 'mapping' | 'entity_type' | 'metric' | 'dimension' | 'page' | 'auto';
export interface Proposal {
  objects: Array<
    | { kind: 'entity_type'; document: EntityTypeInput }
    | { kind: 'metric'; document: MetricInput }
    | { kind: 'dimension'; document: DimensionInput }
    | { kind: 'page'; document: PageInput }
    | { kind: 'mapping'; sourceId: string; document: MappingParserInput }
  >;
  explanation: string; // shown to the approver
}
```

Events: `modules.enabled`, `modules.disabled`, `ai.proposal_created`, `ai.proposal_resolved`.

### 5.3 Routes

| Route                                                                           | Permission                    | Behaviour                                                               |
| ------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------- |
| `GET /modules`, `POST /modules/:key/enable`, `POST /modules/:key/disable`       | `modules.manage`              | R6.1 to R6.5                                                            |
| `POST /assistant/proposals` `{ kind, instruction, sourceId? }`                  | `ai.generate`                 | Runs generation (worker job for long requests), returns the proposal id |
| `GET /assistant/proposals`, `GET /assistant/proposals/:id`                      | `ai.generate` or `ai.approve` | Queue and detail with validation and preview data                       |
| `PUT /assistant/proposals/:id`                                                  | `ai.approve`                  | Edit before approval; revalidates                                       |
| `POST /assistant/proposals/:id/approve`, `POST /assistant/proposals/:id/reject` | `ai.approve`                  | R6.16, R6.17                                                            |

## 6. Tasks

### Demo track (in this order; parallel where marked)

- [x] T6.1 Tenant modules: migration 0012, `TenantModuleRegistry`, enable and disable with seeding as drafts, filtering in the API, permissions. (R6.1 to R6.5) Tests: isolation; enable seeds drafts once; disable hides pages and menu entries, keeps data; platform modules cannot be disabled; refusal without `modules.manage`.
- [x] T6.2 Generated module index for the web app, palette and portal filtering, Modules screen. (R6.2, R6.6; ADR 0011) Tests: lint fixture refuses a hand-written module import; generator output for a fixture `TESSERA_MODULES`; e2e enable and disable. (after T6.1)
- [x] T6.3 Sample module `modules/demo-insights` with `variance_card` and page `variance`. (R6.7, R6.8) Tests: widget unit tests with fixture query results; compiler tests for its two period queries; manifest validation. (parallel with T6.2; listed in `TESSERA_MODULES` by the demo `.env.example`)
- [x] T6.4 AI generation service and proposal schemas, migration 0013, mapping suggestion end to end. (R6.9 to R6.13, R6.18) Tests: fake-provider proposals per kind validate; invalid output stored as `invalid` with errors; forbidden objects rejected; context contains no secrets or other tenant data (asserted on the request the fake receives); isolation. (after Spec 03 T3.1)
- [x] T6.5 Approval queue: edit, approve into drafts with AI and approver attribution, reject. (R6.14 to R6.17) Tests: approval creates drafts through the same services with audit naming both actors; nothing published; transaction rolls back when one object fails. (after T6.4)
- [ ] T6.6 Assistant and Approvals screens with previews (page in the Spec 04 builder preview, mapping in the parser preview). (R6.14, R6.15, R6.18) Tests: e2e with the fake provider from request to published page. (after T6.5 and Spec 04 T4.3)
- [ ] T6.7 Gate run `pnpm gate:06` with evidence in `docs/specs/evidence/06/`; `docs/DEMO.md` modules and assistant storyline. A person ticks the gate.

### After the demo (planned, in order)

- [ ] T6.8 Module versions and upgrades per tenant, with migration of seeded drafts.
- [ ] T6.9 Module settings forms from a settings schema in the manifest.
- [ ] T6.10 AI generation of menus and saved reports.
- [ ] T6.11 Multi-turn refinement of a proposal before approval.
- [ ] T6.12 The first real customer module, once the pilot tenants are named.

## 7. Test plan

The gate scenario in section 2 as `e2e/gate-06.spec.ts` with the fake provider in CI and the real provider in the demo run (evidence states which ran). Fixtures: recorded fake outputs for the mapping suggestion of `Movements API`, for the dashboard request in the gate, and one output that tries to grant a permission, to prove the refusal.

## 8. Open questions

- [x] (default adopted 2026-12-18) Sample module name and content: proposed `demo_insights` with a period-over-period variance card, chosen because it needs a new widget type (a real reason for a module, architecture "Configuration before code"). (Product owner, before T6.3)
- [x] (default adopted 2026-12-18) Who may approve AI proposals by default: proposed Tenant Admin only. (Product owner, before T6.5)

## 9. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | By    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| 2026-12-18 | Created from `docs/ARCHITECTURE.md` and ADRs 0003, 0006 and 0009. Demo track T6.1 to T6.7 holds the features the product owner selected for the demo (modules per tenant, a sample customer module, AI mapping suggestion, AI configuration generation); the approval queue is included because AI output is never published without approval (CLAUDE.md). ADR 0011 proposes the generated module index for the web app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Agent |
| 2026-12-18 | Approved by the product owner, who asked to start development with the proposed defaults.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Agent |
| 2026-12-18 | T6.1 (agent-added): `tenant_modules` (migration 0012) holds one row per tenant per customer module, with `seeded_at` so only the first enable seeds; disable keeps the row and re-enable restores the kept configuration. Platform modules carry a manifest flag `platform: true` (platform_bi and the connector modules, connector_pdf included at merge) and have no row. `config_objects.module_key` marks seeded pages and menus; while their module is disabled they are left out of `GET /config/:kind`, the published `GET` returns 404 and menu entries pointing at them are removed; drafts stay readable with `?state=draft`. Seeding goes through `ConfigService.seedModuleDrafts` with the same validation as a human save; a key already used is reported `exists` and left alone. Audit `config.seed`, `modules.enable`, `modules.disable`; events `modules.enabled`, `modules.disabled`, `config.changed`. `modules.manage` is core: new tenants get it via `provisionTenant`, existing Tenant Admin roles via 0012. Manifests gain a `menus` contribution. `GET /modules/enabled` (`pages.view`) returns hidden contribution keys for the web. The API folder is `apps/api/src/tenant-modules/` because the boundary rule matches any `modules/` path. At merge, `RolesService.grantablePermissions` was routed through `permissionsForTenant`. Open for T6.2/T6.3: the API widget validator knows only core widget types, so seeding a page with a module widget fails until it learns module types. Known limits: a disabled module's connector drops out of the picker only, and users keep a disabled module's permissions in their session.                                                                                                                                             | Agent |
| 2026-12-18 | T6.3 (agent-added): `@tessera/demo-insights` (key `demo_insights`, customer module) contributes widget type `variance_card`, page `variance` (draft on enable) and menu `demo_insights` (its own key, since seeding never overwrites `main`). The root entry is server-safe (definition without component, options Zod and JSON Schema, query spec of one metric and no dimensions, `defaultSize` 4x3); `./web` adds the component and examples and exports `manifest` for the generated index. R6.8 deviation, accepted by the coordinator: the comparison needs a second semantic query, so widget types gain an optional, generic `companionQueries(query, options)` in `@tessera/widgets`, run by the portal widget slot and builder preview after page filters are merged and passed as `companions`; widgets still never fetch or hold SQL. `previous_period` is the same number of days immediately before; `same_period_last_year` moves both ends back a year (29 February becomes 28 February). Changes are exact on decimal strings; zero previous shows no percentage; a currency split gives one line per currency; warnings from both periods are shown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Agent |
| 2026-12-18 | T6.4 (agent-added): routes and statuses follow Spec 06 5.3 and R6.14: `POST`/`GET /assistant/proposals`, `GET /assistant/proposals/:id`, status `proposed`, plus `failed` for a request where the gateway gave no output (stored, audited, gateway error returned: 429, 422 or 502). Generation runs in the API request. The model fills a strict wire shape (`proposalWireSchema(kinds)`: open maps as key/value arrays, unions as one object with a discriminator) decoded by `decodeProposalWire` into the canonical `proposalSchema`; the platform sets a mapping's `sourceId`. The output schema runs decoding, configuration schemas and tenant checks (references, a model build, each widget query compiled but never run, `ConfigService.checkDraft`, available widget types and permissions, module-owned pages refused, mapping targets and columns), so the gateway's retry carries the R6.11 problems; the last attempt is kept for an `invalid` proposal. A mapping is previewed with `ParsersService.previewMappingBySource` (split out at merge): validation errors or missing columns make it invalid, rejected sample rows are warnings. R6.12: objects outside the request kind, and permission, role, module, schedule, user, secret, source and tenant objects or properties, are refused with a reason. Context holds the tenant's own configuration and, for a mapping, the source name and connector and up to 20 redacted raw payloads; `context_summary` stores keys and counts only. The usage link passes the proposal id as `runId`. `ai.generate` is core (new tenants via `provisionTenant`, existing Tenant Admin roles via 0013); mapping suggestions also need `sources.manage`. Fake fixtures may match on instruction only (`packages/ai/fixtures/assistant-demo.json`). | Agent |
| 2026-12-18 | T6.2 (agent-added): `apps/web/generated/modules.ts` is git-ignored (ADR 0011) and regenerated by the web app's dev, build and typecheck scripts, root `pnpm test` and `pnpm lint`, and the e2e global setup; it imports `manifest` from each listed module's `./web` export and skips packages without one; an unknown name or unresolvable web entry fails generation. Modules with web entries are apps/web dependencies, and `next.config` transpiles every `@tessera/*` dependency. A module's root manifest contributes widget types as `WidgetTypeSchema` (options schema and query spec, no React); the API validator covers core plus loaded modules' types (core keys cannot be overridden) and refuses saving or publishing a page using a disabled module's widget type. The web registry filters `hidden.widgetTypes` from the palette and renders a neutral placeholder in the portal without running its queries; if the API cannot answer, all module types are hidden. `?visible=true` on a tenant's own menu appends items of published menus seeded by enabled modules. A module's web entry must not pull runtime code from `@tessera/core`; demo-insights keeps its manifest in `src/shared.ts`. Manifests gain an optional `description`. Open: `scripts/demo-seed.ts` still validates widgets with core types only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Agent |
| 2026-12-18 | T6.5 (agent-added): `ai.approve` is core (new tenants via `provisionTenant`, existing Tenant Admin roles via migration 0015); list and detail accept `ai.generate` or `ai.approve`; edit, approve and reject need `ai.approve` and refuse AI actors; the requester may approve. Approval runs the human services as an AI context acting for the approver (actor type `ai`, actor id the approver), so history and audit name both; 0015 adds `config_object_versions.generation_id` (set only on AI versions) so page history names the proposal; the `ai.approve` audit row holds requester, approver and created objects with one correlation id. One transaction: the entity type, semantic, configuration and parser services gained in-transaction variants with the same checks, audit and events; objects are created in dependency order, a `create` expects version 0, and any failure rolls everything back, leaving the proposal `proposed` with `approvalError` and an `ai.approve_failed` audit row. Nothing is published: pages are drafts, and `ConfigService.publish` and `rollback` refuse AI actors; entity types and definitions have no draft state and are created through their normal services; an approved mapping is saved as the source's parser (records change on replay or the next run). Edits are validated by `checkProposal` and `AssistantService.revalidate`; edit and reject apply to `proposed` or `invalid`, approve only to `proposed`; review updates are conditional on status and approval locks the row.                                                                                                                                                                                                                                                         | Agent |
