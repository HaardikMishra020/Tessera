# Spec 05 gate evidence

Produced by `pnpm gate:05` (`e2e/gate-05.spec.ts`) on 2026-12-18 at 2026-12-18T15:12:37.187Z.

| | |
| --- | --- |
| Result | every step passed |
| Commit | `326d47abe8168d146b83e4828c1ea34806776464` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; the REST stand-in (`tooling/demo-server`) on `http://localhost:4500`; tenant `demo` from `pnpm demo:seed`; Chromium 1440x900 |
| Tenant onboarded | `acme` ("Acme") on `http://acme.localhost:3000` |
| Hosts | platform `http://admin.localhost:3000`, new tenant `http://acme.localhost:3000`, demo `http://demo.localhost:3000` |
| Scenario | docs/specs/05-admin-onboarding.md, section 2 |

## Steps

1. **Tenant `acme` created** ([01-tenant-created.png](./01-tenant-created.png))
   - Signed in as the platform administrator on http://admin.localhost:3000; the tenant was created from the platform console's "Create a tenant" form with its first administrator.
2. **Entity type `party` from its archetype** ([03-entity-type.png](./03-entity-type.png))
   - Entity types → Create → archetype `party`: name, type, identifier (natural key), email, phone, address.
3. **CSV upload `fixtures/parties.csv`** ([04-csv-upload.png](./04-csv-upload.png))
   - Uploads → Party → file `parties.csv`: Uploaded 6 rows (6 new raw records, columns: Identifier, Name, Type, Region). Save a mapping, then replay to parse.
   - No mapping exists yet, so the rows are stored as raw records and wait for one.
4. **REST source: connection tested** ([06-rest-source-test.png](./06-rest-source-test.png))
   - Sources → New source → REST API, URL `http://localhost:4500/api/parties` (the REST stand-in, `tooling/demo-server`), id field `identifier`: Connected. localhost:4500 answered HTTP 200 with 8 records at the response root.
5. **REST source: "Run now" before a mapping** ([07-rest-source-run.png](./07-rest-source-run.png))
   - manual run: status succeeded, fetched 8, written 0, merged 0, rejected 0; the run history marks it as awaiting a mapping.
6. **CSV mapping saved** ([08-csv-mapping.png](./08-csv-mapping.png))
   - Columns `Identifier`, `Name`, `Type` → fields `identifier`, `name`, `party_type`, previewed then saved (version 1).
7. **REST mapping saved** ([09-rest-mapping.png](./09-rest-mapping.png))
   - Record fields `identifier`, `name` → fields `identifier`, `name`, previewed over the run then saved (version 1).
8. **Both sources run with their mappings** ([11-runs-written.png](./11-runs-written.png))
   - Upload: Replay on the upload run → replay run: status succeeded, fetched 6, written 6, merged 0, rejected 0.
   - Parties API: Replay on the first run → replay run: status succeeded, fetched 8, written 2, merged 6, rejected 0.
   - Typed `party` records: 8, the union of the CSV's and the stand-in's identifiers (the natural key merges the parties both sources hold).
9. **Page `onboarding_overview` built and published** ([13-page-builder.png](./13-page-builder.png))
   - Semantic → metric `party_count` (count of `party`), then Pages → builder: a KPI card on that metric showing 8 in the live preview; saved, published, and added to menu `main`, which the builder publishes.
10. **Step 6 marked not needed** ([15-modules-not-needed.png](./15-modules-not-needed.png))
   - The administrator marked the modules step not needed on the Onboarding page; the mark records who and when (audit `onboarding.mark_not_needed`).
11. **Module `demo_insights` enabled** ([16-module-enabled.png](./16-module-enabled.png))
   - Modules → Demo insights → Enable: its pages and menus are seeded as drafts for review (audit `modules.enable`).
12. **Role `Analyst` in the role editor** ([17-role-editor.png](./17-role-editor.png))
   - Roles → Create a role: name `Analyst`, permissions `pages.view` and `semantic.query` chosen from the registry, grouped by owner with descriptions.
13. **User `analyst@acme.local` with role Analyst** ([18-user-created.png](./18-user-created.png))
   - Users and roles → Create user: `analyst@acme.local` holding only `Analyst`.
14. **Platform tenant list: 8 of 8** ([20-tenant-list.png](./20-tenant-list.png))
   - The tenant list links `acme` to its onboarding with the same progress.
15. **Analyst on http://acme.localhost:3000** ([21-analyst-portal.png](./21-analyst-portal.png))
   - Opened the portal URL from step 8 (`http://acme.localhost:3000/`), signed in as `analyst@acme.local`; the menu lists `Parties overview`, which renders the KPI (8) from the semantic query API.
16. **Analyst refused the admin screens** ([22-analyst-refused.png](./22-analyst-refused.png))
   - Signed in as `analyst@acme.local`: the console navigation lists only Records; Onboarding, Entity types, Sources, Pages, Modules, Users, Roles and Audit each answer with the permission they need.
17. **Audit log of the onboarding** ([23-audit-log.png](./23-audit-log.png))
   - 22 audit rows for tenant `acme`; every action of the walkthrough is there (table in this README).
18. **Tenant demo cannot see acme** ([24-demo-isolation.png](./24-demo-isolation.png))
   - Signed in as admin@demo.local on http://demo.localhost:3000: `onboarding_overview` is 404; the API lists none of acme's sources, roles or users and answers 404 for its source, runs, page and role.

## Onboarding progress after each action

Read from `GET /onboarding` after each action (waiting for the worker where a run was queued) and checked against the Onboarding page, whose progress line and per-step `data-status` matched every time. Statuses: done, todo, n/a (marked not needed). Progress never fell.

| # | Action | Progress | 1 tenant | 2 sources | 3 mappings | 4 ingestion | 5 dashboards | 6 modules | 7 users | 8 access | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Tenant created; onboarding opened | **1 of 8** | done | todo | todo | todo | todo | todo | todo | todo | [02-onboarding-start.png](./02-onboarding-start.png) |
| 2 | Entity type created | **1 of 8** | done | todo | todo | todo | todo | todo | todo | todo | |
| 3 | CSV uploaded | **2 of 8** | done | done | todo | todo | todo | todo | todo | todo | [05-onboarding-after-upload.png](./05-onboarding-after-upload.png) |
| 4 | REST source created and run | **2 of 8** | done | done | todo | todo | todo | todo | todo | todo | |
| 5 | CSV mapped (the REST source still is not) | **2 of 8** | done | done | todo | todo | todo | todo | todo | todo | |
| 6 | Both sources mapped | **3 of 8** | done | done | done | todo | todo | todo | todo | todo | [10-onboarding-after-mappings.png](./10-onboarding-after-mappings.png) |
| 7 | Both sources run with their mappings | **4 of 8** | done | done | done | done | todo | todo | todo | todo | [12-onboarding-after-runs.png](./12-onboarding-after-runs.png) |
| 8 | Page built, published and added to the menu | **6 of 8** | done | done | done | done | done | todo | todo | done | [14-onboarding-after-page.png](./14-onboarding-after-page.png) |
| 9 | Modules step marked not needed | **7 of 8** | done | done | done | done | done | n/a | todo | done | |
| 10 | Customer module enabled | **7 of 8** | done | done | done | done | done | done | todo | done | |
| 11 | Role and user created | **8 of 8** | done | done | done | done | done | done | done | done | [19-onboarding-complete.png](./19-onboarding-complete.png) |

Counts behind the final statuses:

- **tenant**: 1 entity type defined
- **sources**: 1 source, 1 upload source with records
- **mappings**: 2 of 2 sources with runs mapped
- **ingestion**: 2 succeeded runs with records, 8 records
- **dashboards**: 1 published page
- **modules**: 1 module enabled
- **users**: 2 users, 1 besides the first administrator with a role
- **access**: active, 1 published menu

## Runs

| Source | Trigger | Status | Fetched | Written | Merged | Rejected |
| --- | --- | --- | --- | --- | --- | --- |
| Parties API | manual | succeeded | 8 | 0 | 0 | 0 |
| Upload: parties.csv | replay | succeeded | 6 | 6 | 0 | 0 |
| Parties API | replay | succeeded | 8 | 2 | 6 | 0 |

Typed `party` records after the runs: 8. The CSV and the stand-in share most identifiers; the natural key `identifier` merges them, so the written counts of the two runs add up to the record total.

## The custom-role user

`Analyst` holds `pages.view` and `semantic.query`; the user `analyst@acme.local` holds only that role.

| Check | Expected | Actual |
| --- | --- | --- |
| Portal http://acme.localhost:3000/onboarding_overview from the menu | heading "Parties overview", KPI 8 | `heading visible, KPI 8` |
| GET /auth/me permissions | pages.view, semantic.query | `pages.view, semantic.query` |
| Admin console navigation | Records only (opened by semantic.query) | `Records` |
| Admin screen /admin/onboarding | refused, needs users.manage | `This section needs the permission users.manage.` |
| Admin screen /admin/entity-types | refused, needs entity_types.manage | `This section needs the permission entity_types.manage.` |
| Admin screen /admin/sources | refused, needs sources.manage | `This section needs the permission sources.manage.` |
| Admin screen /admin/pages | refused, needs pages.edit | `This section needs the permission pages.edit.` |
| Admin screen /admin/modules | refused, needs modules.manage | `This section needs the permission modules.manage.` |
| Admin screen /admin/users | refused, needs users.manage | `This section needs the permission users.manage or roles.manage.` |
| Admin screen /admin/roles | refused, needs roles.manage | `This section needs the permission roles.manage.` |
| Admin screen /admin/audit | refused, needs audit.view | `This section needs the permission audit.view.` |
| API GET /onboarding | 403 | `403 {"error":"forbidden","message":"Missing permission users.manage","details":{"permission":"users.manage","tenantId":"d9109ef8-23d3-4981-96ab-` |
| API GET /users | 403 | `403 {"error":"forbidden","message":"Missing permission users.manage or roles.manage","details":{"permission":"users.manage","anyOf":["users.mana` |
| API POST /roles (grant itself more) | 403 | `403 {"error":"forbidden","message":"Missing permission roles.manage","details":{"permission":"roles.manage","tenantId":"d9109ef8-23d3-4981-96ab-` |
| API GET /sources | 403 | `403 {"error":"forbidden","message":"Missing permission sources.manage","details":{"permission":"sources.manage","tenantId":"d9109ef8-23d3-4981-9` |
| API POST /config/pages/onboarding_overview/publish | 403 | `403 {"error":"forbidden","message":"Missing permission pages.publish","details":{"permission":"pages.publish","tenantId":"d9109ef8-23d3-4981-96a` |
| API POST /onboarding/steps/modules/not-needed | 403 | `403 {"error":"forbidden","message":"Missing permission modules.manage","details":{"permission":"modules.manage","tenantId":"d9109ef8-23d3-4981-9` |

## Audit rows of the role, user, module and not-needed actions

| At | Action | Actor | Target | Before | After |
| --- | --- | --- | --- | --- | --- |
| 2026-12-18T15:12:55.169Z | `users.create` | platform_admin | user `e30f71e2-6aef-41fc-b9e3-9a67bf75e681` | `null` | `{"email":"analyst@acme.local","roles":["Analyst"]}` |
| 2026-12-18T15:12:54.606Z | `roles.create` | platform_admin | role `4b2956dc-d706-484e-ad44-6e01e597c0ea` | `null` | `{"name":"Analyst","permissions":["pages.view","semantic.query"]}` |
| 2026-12-18T15:12:53.475Z | `modules.enable` | platform_admin | module `demo_insights` | `null` | `{"seeded":[{"key":"variance","kind":"page","outcome":"seeded"},{"key":"demo_insights","kind":"menu","outcome":"seeded"}],"enabled":true,"version":"0.1.0"}` |
| 2026-12-18T15:12:52.551Z | `onboarding.mark_not_needed` | platform_admin | onboarding_step `modules` | `{"notNeeded":null}` | `{"notNeeded":{"at":"2026-12-18T15:12:52.543Z","actorId":"6b9f182d-1d47-4650-b14c-9c39578b528e","actorType":"platform_admin"}}` |

<details>
<summary>Every audit row of tenant `acme` (22), oldest first</summary>

| At | Action | Actor | Target type | Target |
| --- | --- | --- | --- | --- |
| 2026-12-18T15:12:39.025Z | `tenants.create` | platform_admin | tenant | `d9109ef8-23d3-4981-96ab-3b5fbdcbce65` |
| 2026-12-18T15:12:39.209Z | `auth.platform_act_as` | platform_admin | tenant | `d9109ef8-23d3-4981-96ab-3b5fbdcbce65` |
| 2026-12-18T15:12:40.285Z | `entity_types.create` | platform_admin | entity_type | `820c950f-4c24-4adb-b6f7-defdcedb8ef1` |
| 2026-12-18T15:12:42.415Z | `uploads.create` | platform_admin | connector_run | `fd115e56-0e3b-4664-9c54-295760dfc643` |
| 2026-12-18T15:12:43.652Z | `sources.create` | platform_admin | data_source | `27a3b2c8-42c6-4208-b34f-c7e23c9ba8b5` |
| 2026-12-18T15:12:44.532Z | `sources.run` | platform_admin | connector_run | `b47f9a70-0dce-4978-b70e-9ff26f66e449` |
| 2026-12-18T15:12:45.830Z | `parsers.create` | platform_admin | parser | `51950e71-2aa6-42b6-bc05-4b76c1c8f481` |
| 2026-12-18T15:12:46.613Z | `parsers.create` | platform_admin | parser | `c3dedcd1-655e-4c33-bd92-6ae3570900d4` |
| 2026-12-18T15:12:47.382Z | `records.replay` | platform_admin | connector_run | `d8c8f6ad-2da6-41b1-9856-42c3d0e4043b` |
| 2026-12-18T15:12:47.831Z | `records.replay` | platform_admin | connector_run | `5ec21536-ac25-44ba-8e05-7db187402f0a` |
| 2026-12-18T15:12:50.333Z | `semantic.create` | platform_admin | semantic_metric | `72b6dddf-a490-4031-962f-0a9efec3065e` |
| 2026-12-18T15:12:51.564Z | `config.save` | platform_admin | config_object | `778366ce-8b7d-4ef0-940b-8eb829555c57` |
| 2026-12-18T15:12:51.636Z | `config.publish` | platform_admin | config_object | `778366ce-8b7d-4ef0-940b-8eb829555c57` |
| 2026-12-18T15:12:51.822Z | `config.save` | platform_admin | config_object | `1c9cba26-d5dd-48a6-bf79-ce4eee530acc` |
| 2026-12-18T15:12:51.847Z | `config.publish` | platform_admin | config_object | `1c9cba26-d5dd-48a6-bf79-ce4eee530acc` |
| 2026-12-18T15:12:52.551Z | `onboarding.mark_not_needed` | platform_admin | onboarding_step | `modules` |
| 2026-12-18T15:12:53.475Z | `config.seed` | platform_admin | config_object | `cbf09923-514d-4f44-a3d8-d11cf65457a0` |
| 2026-12-18T15:12:53.475Z | `config.seed` | platform_admin | config_object | `daae6a09-8c92-4113-93c3-acb4af4e52ef` |
| 2026-12-18T15:12:53.475Z | `modules.enable` | platform_admin | module | `demo_insights` |
| 2026-12-18T15:12:54.606Z | `roles.create` | platform_admin | role | `4b2956dc-d706-484e-ad44-6e01e597c0ea` |
| 2026-12-18T15:12:55.169Z | `users.create` | platform_admin | user | `e30f71e2-6aef-41fc-b9e3-9a67bf75e681` |
| 2026-12-18T15:12:56.613Z | `auth.sign_in` | user | session | `13378900-f544-4940-9cbf-bdc816ea0840` |

</details>

## Isolation: tenant `demo` sees nothing of `acme`

| Check | Expected | Actual |
| --- | --- | --- |
| GET /sources as the demo administrator | no source 27a3b2c8-42c6-4208-b34f-c7e23c9ba8b5 | `6 sources, none of acme's` |
| GET /roles as the demo administrator | no role 4b2956dc-d706-484e-ad44-6e01e597c0ea | `3 roles: Editor, Tenant Admin, Viewer` |
| GET /users as the demo administrator | no analyst@acme.local | `2 users, none of acme's` |
| GET /sources/27a3b2c8-42c6-4208-b34f-c7e23c9ba8b5 (acme's REST source) | 404 | `404` |
| GET /sources/27a3b2c8-42c6-4208-b34f-c7e23c9ba8b5/runs | 404 | `404` |
| GET /config/pages/onboarding_overview (acme's published page) | 404 | `404` |
| PUT /roles/4b2956dc-d706-484e-ad44-6e01e597c0ea (acme's Analyst role) | 404 | `404` |
| GET /onboarding as the demo administrator | tenant demo | `demo` |
| Sign-in on http://demo.localhost:3000 with acme's Analyst | refused | `401` |
| Portal http://demo.localhost:3000/onboarding_overview | 404 | `404` |

## Decisions a reviewer should know

- The slug is `acme` on a fresh environment; a re-run against kept data onboards `acme-<suffix>` instead, so every run starts from a tenant with nothing in it.
- Step 1 is done as soon as the tenant exists (T5.3), so a fresh tenant opens at 1 of 8 rather than with all eight open.
- Every step was carried out on a console screen. The only API calls the gate makes are reads (the checklist, run lists, record totals, the audit log) and the refused calls of the isolation and role checks.
- The CSV upload is mapped and parsed with Replay, and the REST source is run once before its mapping so the mapping editor has sample columns, then replayed: that is how the console orders an upload or a first run that arrives before a mapping. Progress stays level while one of two sources with runs is unmapped (step 3 needs every source with runs mapped).
- Building the page also publishes menu `main` from the builder's "Add to menu", which completes step 8 (tenant active, routed, published menu) before the users step; the portal URL is opened from step 8 at the end.
- Step 6 is first marked not needed (audit `onboarding.mark_not_needed`), then module `demo_insights` is enabled on the Modules screen, which makes it done: a done step stays done whether or not it is marked.
- "Cannot open the admin console" is checked as: the console navigation offers only Records, which `semantic.query` opens (a read-only records view), and every configuration screen and API answers with the permission it needs.

A person reviews this folder and ticks **Gate 5 passed** in `PROGRESS.md`; the test never does.
