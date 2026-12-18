# @tessera/web

Next.js application serving both the tenant portal (on tenant subdomains) and the admin console (on the platform host and, for tenant users with the right permissions, under `/admin` on their tenant host), gated by role. Pages render from configuration through the widget registry; there is no tenant-specific code here.

## Admin console (T1.15, R1.36, R1.37)

The console lives under `app/admin/**` with its components in `components/admin/**` and server-side helpers in `lib/admin/*.ts`. Reads happen in server components through `apiFetch` (which forwards the request host and session cookie to the API); writes happen in small client components that call `/api/v1/...` from the browser, which `proxy.ts` forwards to the API with the browser's own cookie. Every form shows the API's error message and, for validation failures, each Zod issue next to its path.

Screens are "generated JSON forms" (R1.37): a textarea holding the document plus an outline of the JSON Schema generated from the Zod schema (`jsonSchemaOf` in `@tessera/schemas`), so the form cannot drift from what the API accepts. Polished builders are Spec 04.

### How to reach it

| Host                              | Who                                                                                             | Entry                                                                                                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin.localhost:3000` (platform) | Platform administrator (seeded `SEED_PLATFORM_ADMIN_EMAIL`)                                     | `/` shows the sign-in form, then the tenant list, the create-tenant form and the "act on a tenant" selector. Every section below then works on the acting tenant. `/` and `/admin` are the same page here. |
| `<slug>.localhost:3000` (tenant)  | A tenant user whose roles carry the section's permission (the seeded Tenant Admin has them all) | Sign in on the portal at `/sign-in`, then open `/admin`. Sections the user may not open show the permission they need.                                                                                     |

### Sections

| URL                                            | Section         | Permission                                | What it does                                                                                                                                                                         |
| ---------------------------------------------- | --------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/admin`                                       | Tenants / home  | platform administrator                    | Tenant list, create tenant (`POST /platform/tenants`), act-as selector. On a tenant host: links to the sections.                                                                     |
| `/admin/entity-types`, `/new`, `/:key`         | Entity types    | `entity_types.manage`                     | List; create from an archetype or from JSON; edit the JSON with an optimistic `?version=`; archive.                                                                                  |
| `/admin/uploads`, `/admin/uploads/:key`        | Uploads         | `records.upload`, `sources.manage`        | Pick an entity type; upload a CSV or XLSX (multipart); runs with status and a Replay button; mapping editor with Preview (first 50 rows, mapped data and per-field errors) and Save. |
| `/admin/semantic`, `/:kind/new`, `/:kind/:key` | Semantic        | `semantic.manage`                         | Dimensions and metrics with create, edit and delete; the built model's fields so dimension keys (`entity_type.field`) are visible.                                                   |
| `/admin/pages`, `/new`, `/:key`                | Pages           | `pages.edit` (`pages.publish` to publish) | Draft and published versions, draft JSON editor, Publish, history with Rollback, preview link to the portal (`/<pageKey>?preview=1` on the tenant host).                             |
| `/admin/menus`, `/new`, `/:key`                | Menus           | `pages.edit` (`pages.publish` to publish) | Same as pages for menus.                                                                                                                                                             |
| `/admin/users`                                 | Users and roles | `users.manage` (read: or `roles.manage`)  | Users with roles, create a user with a password and roles, change a user's roles; roles with their permissions.                                                                      |
| `/admin/audit`                                 | Audit log       | `audit.view`                              | Newest first, 50 per page, with the before/after payload on demand.                                                                                                                  |

`proxy.ts` rewrites every path on the platform host to `/admin/...`, forwards `/api/v1/*` to the API with `X-Forwarded-Host`, and no longer blocks `/admin` on tenant hosts. The e2e walkthrough in `e2e/admin.spec.ts` drives every section and is what the Spec 01 gate reuses.
