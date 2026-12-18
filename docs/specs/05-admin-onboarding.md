# Spec 05: Admin console and onboarding

Status: Approved
Owner: Product owner
Approved on: 2026-12-18 (the product owner asked to start development with the proposed defaults)
Architecture sections: Authentication, users, roles and permissions (roles and permissions, audit log); Configuration-driven UI (portal and admin console); Scheduling, freshness and ingestion monitoring (monitoring in the portal); Product vision section 6, "Expected Outcome"; MVP build order (increment 5).

## 1. Goal

When this increment is done a platform administrator onboards a new customer end to end by configuration, following the eight steps of the product vision (create the customer, configure sources, configure parsers and mappings, start ingestion, configure dashboards, enable modules, create users and permissions, give access on the subdomain) from one guided checklist that reads the tenant's real state. Tenant administrators can create their own roles from the registered permissions. After the demo the increment adds invitations, email verification, Google sign-in and monitoring in the portal.

The demo track (T5.1 to T5.4) holds the onboarding wizard and custom roles, selected by the product owner on 2026-12-18; the rest follows after the demo (T5.5 onwards).

## 2. Gate

On the demo environment, signed in as the platform administrator: create tenant `acme` from the onboarding page; the checklist shows eight steps, all open. Working through them, using only the console: add a CSV upload and a REST source (stand-in), map both, run them, build a page in the builder (Spec 04), enable a module (Spec 06), create a role `Analyst` with `pages.view` and `semantic.query`, create a user with that role, and open the tenant's portal URL from the last step. Every step turns done by itself as its state appears; the user signs in on `acme.localhost`, sees the published page and cannot open the admin console. Tenant `demo` sees nothing of `acme`. (Increment gate in `PROGRESS.md`: "a new tenant is onboarded end to end by configuration, with users, roles and menus.")

## 3. Scope

In scope (demo track):

- Onboarding checklist per tenant, computed from state, with one action link per step.
- Custom roles: create, rename, set permissions from the registry (core and module permissions with their descriptions), delete when no user holds it; system roles stay read-only.
- Tenant creation from the onboarding page (wraps the existing platform tenant creation).

Out of scope (and where it is covered instead):

- Invitations and email verification (T5.5, needs an ADR for the email service), Google sign-in (T5.6), password reset (T5.7).
- Ingestion monitoring in the portal: next run time, stale data, credential expiry warnings (T5.8).
- Polished admin forms beyond the onboarding path (T5.9), tenant suspension and settings page (T5.10).
- Row-level restrictions within a tenant (future phase, architecture "Resource-level permissions").

## 4. Requirements

### 4.1 Onboarding checklist

- R5.1 The admin console shall show, for a platform administrator acting on a tenant and for that tenant's administrators, an Onboarding page listing the eight steps of the product vision in order, each with its status (`todo`, `done`) and one link to the screen that completes it.
- R5.2 Step status shall be computed from the tenant's state, never stored as a flag: (1) tenant exists; (2) at least one data source other than an upload source, or one upload with records; (3) every source with runs has an active parser; (4) at least one succeeded run that wrote records; (5) at least one published page; (6) at least one enabled module beyond the platform defaults, or the step marked "not needed" by an administrator (stored with who and when); (7) at least one user besides the first administrator, holding a role; (8) the tenant is active and its portal URL answers.
- R5.3 The Onboarding page shall show counts behind each status (sources, records, pages, users) and the tenant's portal URL as a link.
- R5.4 Creating a tenant from the platform console shall open its Onboarding page; tenant creation itself stays as Spec 01 built it (slug, name, first administrator, seeded roles).
- R5.5 Computing the checklist shall use only tenant-scoped reads inside `tenantScope` and existing repositories; it adds no table except the "not needed" marker for step 6, stored in tenant settings.

### 4.2 Custom roles

- R5.6 A user with `roles.manage` shall create a role with a unique name in the tenant and choose its permissions from the permission registry, grouped by owner (core or module key) with each permission's description.
- R5.7 The same user shall rename a custom role, change its permissions, and delete it when no user holds it; system roles (Tenant Admin, Editor, Viewer) shall be shown read-only.
- R5.8 If a request names an unregistered permission, the API shall refuse it with the unknown key (R1.12 invariant).
- R5.9 A user shall not grant a permission they do not hold themselves; the API shall refuse with the permission named.
- R5.10 Every role change shall write an audit row with the permissions before and after, in the same transaction.
- R5.11 A change to a role's permissions shall apply to its users' next request without signing them out.

## 5. Design

### 5.1 Files

- `apps/api/src/onboarding/*`: `GET /onboarding` returns the eight steps with status, counts and links; `PUT /onboarding/steps/modules` marks step 6 not needed.
- `apps/api/src/users/roles.controller.ts` and `roles.service.ts`: `POST /roles`, `PUT /roles/:id`, `DELETE /roles/:id`; `GET /permissions` (registry listing).
- `packages/db`: `RoleRepository` gains `create`, `update`, `delete` with the system-role guard; no migration (roles and role_permissions exist since 0001; `roles.is_system` exists).
- `apps/web/app/admin/onboarding/page.tsx`, `apps/web/app/admin/roles/**`, nav entries; the platform tenant list links each tenant to its Onboarding page.

### 5.2 Key interfaces

```ts
export interface OnboardingStep {
  key:
    'tenant' | 'sources' | 'mappings' | 'ingestion' | 'dashboards' | 'modules' | 'users' | 'access';
  status: 'todo' | 'done' | 'not_needed';
  detail: string; // e.g. "3 sources, 2 with runs"
  href: string; // admin console route that completes the step
}
```

Session permissions are resolved per request from role rows (Spec 01), so R5.11 needs no cache change; if a permission cache exists it is invalidated on role change.

## 6. Tasks

### Demo track (in this order; parallel where marked)

- [x] T5.1 Custom roles API and permissions listing with the guards and audit. (R5.6 to R5.11) Tests: create, update, delete; system role refused; unknown permission refused; grant above own permissions refused; audit rows; isolation (tenant B cannot see or change tenant A's roles); a user's next request reflects the change.
- [x] T5.2 Roles screens. (R5.6, R5.7) Tests: e2e create role `Analyst`, assign to a new user, user sees only what the role allows. (after T5.1)
- [x] T5.3 Onboarding API and page, tenant list links, step 6 "not needed". (R5.1 to R5.5) Tests: each step's status from seeded state, table-driven; isolation; e2e on a fresh tenant. (parallel with T5.1; the modules step reads Spec 06's enabled modules once T6.1 lands and counts only the platform defaults before then)
- [x] T5.4 Gate run `pnpm gate:05` with evidence in `docs/specs/evidence/05/`; `docs/DEMO.md` onboarding storyline. A person ticks the gate. (after Spec 04 T4.3 and Spec 06 T6.2)

### After the demo (planned, in order)

- [ ] T5.5 Invitations with email verification (ADR for the email service).
- [ ] T5.6 Google sign-in behind the same session contract.
- [ ] T5.7 Password reset.
- [ ] T5.8 Ingestion monitoring in the portal: next run time, stale data, credential expiry warnings.
- [ ] T5.9 Admin forms beyond the onboarding path (entity type field editor, semantic definitions forms, menu editor as a tree).
- [ ] T5.10 Tenant settings and suspension.

## 7. Test plan

The gate scenario in section 2 as `e2e/gate-05.spec.ts` on a tenant created by the test, using the REST stand-in and a CSV fixture. Unit tests for the status computation with seeded states for each step.

## 8. Open questions

- [x] (default adopted 2026-12-18) Step 6 counts as done when a module is enabled or an administrator marks it not needed; confirm this reading of "add customer-specific modules if required". (Product owner, before T5.3)

## 9. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | By    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 2026-12-18 | Created from `docs/ARCHITECTURE.md` and the product vision's eight onboarding steps. Demo track T5.1 to T5.4 holds the onboarding wizard and custom roles the product owner selected for the demo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Agent |
| 2026-12-18 | Approved by the product owner, who asked to start development with the proposed defaults.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Agent |
| 2026-12-18 | T5.1 (agent-added): custom roles live in `RolesService`/`RolesController` (apps/api/src/users) over `RoleRepository`; `GET /roles` also returns `userCount`. System roles are refused with 409 `system_role`, delete while held 409 `role_in_use`, names unique per tenant ignoring case (409 `name_taken`); unknown keys 400 naming each key. R5.9 checks only keys a change adds; a platform administrator acting on the tenant may grant any registered permission. Audit actions `roles.create`, `roles.update`, `roles.delete` with before/after; no event, as the API publishes none for identity changes. R5.11 needs no cache change: permissions are resolved from role rows on every request. `RolesService.grantablePermissions()` is the single place for per-tenant module filtering (T6.1).                                                                                                                                                                                                                                                                                                                                       | Agent |
| 2026-12-18 | T5.2 (agent-added): Roles screens at `/admin/roles`, `/admin/roles/new` and `/admin/roles/[id]`, gated by `roles.manage` through `tenantGate`; a role is loaded from `GET /roles` (there is no `GET /roles/:id`); edits send only changed fields. A permission the user does not hold and the role does not already carry is disabled and labelled; select-all skips it; the API's `grant_above_own` refusal is still shown beside the permissions. Delete uses an inline confirmation, disabled with the reason for system roles and roles users hold. User create and edit forms already list custom roles from `GET /roles`; they gain only a link to Roles.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Agent |
| 2026-12-18 | T5.3 (agent-added): reading the checklist needs `users.manage`; marking step 6 not needed needs `modules.manage` (AI actors refused); no new permission. Routes are `POST` and `DELETE /onboarding/steps/:key/not-needed` instead of 5.1's `PUT /onboarding/steps/modules`; only `modules` is optional (other known keys 400, unknown 404). The mark lives in `tenants.settings.onboarding.notNeeded.modules` merged at top level, keeping `reportingCurrency` and `ai`; audit `onboarding.mark_not_needed`/`onboarding.unmark_not_needed`. Statuses are `todo`, `done`, `not_needed`; progress counts done and not needed. Step rules: (2) excludes upload and archived sources; (3) every source with runs has an active parser; (4) a succeeded run that wrote records; (6) any non-platform module enabled; (7) a user besides the first administrator holds a role; (8) tenant active with routing and a published menu. A fresh tenant shows 1 of 8. Tenant creation offers "Open its onboarding" rather than redirecting, so the existing admin e2e stays valid; the tenant list shows N of 8 via `GET /platform/onboarding` and act-as. | Agent |
| 2026-12-18 | T5.4 (agent-added): the gate onboards `acme`, or `acme-<suffix>` when it exists. It expects 1 of 8 at the start (step 1 is done once the tenant exists, T5.3) rather than section 2's "all open". Both sources are mapped before either replay so progress never goes down; the REST source runs once before its mapping so the editor has sample columns. The builder's "Add to menu" completes the menu step before the users step. Step 6 is marked not needed (for audit evidence) and then demo-insights is enabled; a done step stays done. "Cannot open the admin console" is checked as: the navigation offers only Records (read-only, opened by `semantic.query`) and every configuration screen and API refuses with the permission it needs (open question whether Records should be hidden). The runner reuses a stand-in on `DEMO_SERVER_PORT` or starts one without `--mutate`.                                                                                                                                                                                                                                                  | Agent |
