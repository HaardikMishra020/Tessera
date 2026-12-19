# Spec 10: UI refresh, "Carbon and amber"

Status: Built, awaiting gate review
Owner: Product owner
Drafted on: 2026-12-20
Approved on: 2026-12-20
Architecture sections: web app, design tokens (R2.17), widget registry, admin console, portal

## 1. Goal

The admin console and the portal share one light-grey theme today. It has system fonts, one blue accent, and a long flat list of console links in a top bar. It works, but it looks unfinished and gets harder to find your way around as screens are added: the console has 19 links.

When this spec is done:

- **Dark by default.** Both apps open in a dark theme called "Carbon and amber": neutral carbon surfaces, one warm amber accent, IBM Plex Sans for text and IBM Plex Mono for figures, keys and IDs, and nearly square 4 px corners. A person can switch to a light theme built from the same tokens, and the choice is remembered.
- **One family, two moods.** The console is compact and utilitarian: comfortable 40 px table rows, a grouped left sidebar and a toolbar on every screen. The portal is spacious and presentational: a top bar with the tenant's logo slot, larger figures, and more room around charts.
- **No logic changes.** Every screen keeps its behaviour, routes and test ids; only the look and the console's navigation change. The widget package keeps reading the `--tessera-*` variables, so dashboards follow the theme with no change to widget code.

The direction was chosen by the product owner on 2026-12-20, from three samples on the design canvas "Tessera UI revamp: design samples" (direction C). The other choices from that session were: calm and precise, dark by default, one family with two moods, a grouped left sidebar, a modern grotesk typeface and comfortable density.

## 2. Gate

On a fresh demo seed:

1. **Console.** The demo tenant's administrator signs in and sees the console in the dark theme:
   - a grouped left sidebar (Data, Model, Dashboards, Access, AI, Settings), showing only the sections their permissions allow, with the current screen marked;
   - the Sources screen with a title bar, actions, a search and filter row and a table, matching the direction C sample.
2. **Theme switch.** The administrator switches to light. Every console screen in the gate list (section 7) stays readable. Text contrast is at least 4.5:1 in both themes, checked by an automated contrast test on the tokens. The choice survives a reload and a new sign-in.
3. **Portal.** A Viewer opens the demo portal and sees the spacious mood: a top bar with the logo slot and the menu, larger figures, and charts that use the dark chart palette. Switching to light works there too.
4. **Phone width.** At 390 px wide, the sidebar folds into a menu button, tables scroll inside their box, and nothing scrolls sideways.
5. **No regressions.** `pnpm test:e2e` passes with only the selector changes this spec lists (section 5.4). Screenshots of five console screens and two portal pages in both themes go to `docs/specs/evidence/10/`.

Evidence: `pnpm gate:10` passes and writes the screenshots and the contrast report to `docs/specs/evidence/10/`.

## 3. Scope

In scope:

- New token values for both themes in `apps/web/app/tokens.css`, keeping every existing `--tessera-*` name. New tokens for type, spacing, row height, focus, chart series and status colours.
- IBM Plex Sans and IBM Plex Mono, self-hosted through `next/font`, so no request goes to Google at run time.
- A theme switch in the console header and the portal top bar, remembered in a cookie so the server renders the right theme with no flash.
- The console shell: a grouped, collapsible left sidebar; a header with the tenant, the user, the theme switch and Sign out; a standard title bar on each screen (breadcrumb, title, description, actions).
- Restyling every console stylesheet (admin, forms, sources, review, records, mapping editor, builder, roles, assistant, JSON schema form) to the tokens, with tables, buttons, inputs, tabs, badges and notices in one style.
- The portal: a top bar with the logo slot and the menu, the spacious page layout, and restyled figures and widget frames.
- Chart series colours that read well on dark and light, defined as tokens and used by `seriesColour`.
- Phone-width behaviour: the sidebar becomes a menu button, toolbars wrap, tables scroll in their box.

Out of scope:

- Tenant branding (a tenant's own accent colour or logo upload). The logo slot shows the tenant name until branding is specified.
- New screens, new widgets, or any change to what a screen does.
- An icon set. Navigation stays text-only; icons are a later choice.
- Following the operating system's light or dark setting. Dark is the default, as the product owner asked; the switch is a person's own choice.

## 4. Requirements

### 4.1 Tokens and themes

- R10.1 `tokens.css` shall define every existing `--tessera-*` variable for two themes: dark under `:root` (the default) and light under `[data-theme='light']`. Dark values follow direction C:
  - background `#121212`, surface `#1A1A1A`, raised `#222222`, border `#2E2E2E`;
  - text `#EDEDED`, muted `#A6A6A6`, subtle `#8C8C8C`;
  - accent `#F5B544` with text on accent `#1A1206`.
- R10.2 Status colours shall be tokens with a foreground and a background each (success, warning, danger, info). Status shall never be shown by colour alone: every badge has a word.
- R10.3 New tokens:
  - `--tessera-font-heading`;
  - a type scale (`--tessera-text-xs` to `--tessera-text-2xl`);
  - a 4 px spacing scale (`--tessera-space-1` to `--tessera-space-8`);
  - `--tessera-row-height` (40 px);
  - `--tessera-focus-ring`;
  - eight chart series colours (`--tessera-series-1` to `--tessera-series-8`).
- R10.4 Every pair of text and background tokens in each theme shall meet 4.5:1 contrast (3:1 for text 24 px and larger, and for focus rings and borders of inputs against their background). A unit test computes the ratios from `tokens.css`.
- R10.5 No stylesheet or component in `apps/web` shall hold a raw colour outside `tokens.css`. The widget package keeps its `var(--tessera-*, fallback)` form, with fallbacks updated to the dark values.

### 4.2 Theme switch

- R10.6 The console header and the portal top bar shall each have a theme switch: a real button whose label names the theme it switches to.
- R10.7 The choice shall be stored in a `tessera-theme` cookie (`dark` or `light`, one year, `SameSite=Lax`, on the current host). The root layout shall read it on the server and set `data-theme` on `<html>`, so the first paint is in the chosen theme.
- R10.8 With no cookie, the theme shall be dark.

### 4.3 Typography

- R10.9 IBM Plex Sans (400, 500, 600) and IBM Plex Mono (400, 500) shall be loaded through `next/font/google`. The fonts are downloaded at build time and served from the app, and the CSS variables `--tessera-font` and `--tessera-font-mono` point at them.
- R10.10 Figures in tables, key figures, keys and IDs shall use the mono family, or tabular figures in the sans family, so columns of numbers line up.

### 4.4 Console shell

- R10.11 The sidebar shall group the existing links:

  | Group      | Links                                   |
  | ---------- | --------------------------------------- |
  | Data       | Sources, Uploads, Records, Review queue |
  | Model      | Entity types, Semantic                  |
  | Dashboards | Pages, Menus, Filter sets, FX rates     |
  | Access     | Users and roles, Roles, Audit log       |
  | AI         | Assistant, Approvals, AI usage          |
  | Settings   | Onboarding, Modules, Import             |

  Each link keeps its permission rule. A group with no visible link shall not be shown. On the platform host, "Tenants" leads the list.

- R10.12 The current screen's link shall be marked visually and with `aria-current="page"`.
- R10.13 Below 900 px wide, the sidebar shall fold behind a menu button in the header, which opens it as a panel. The panel closes on Escape and on choosing a link, and keyboard focus moves into it and back.
- R10.14 Each console screen shall open with a title bar: an optional breadcrumb, the `<h1>` title, a one-line description, and actions on the right (the primary action in the accent colour). It is built from one shared component.
- R10.15 Existing test ids (`acting-tenant`, `signed-in-as`, `hydrated`, each screen's own) and link texts shall be kept.

### 4.5 Components

- R10.16 One style for each building block, defined once in the admin stylesheet and used everywhere:
  - buttons (primary, secondary, quiet, danger; 40 px tall);
  - inputs, selects and text areas (40 px tall, a visible label, a focus ring, an error state that matches Spec 09's field messages);
  - tabs;
  - tables (40 px rows, uppercase small header, mono figures, a row hover, a box that scrolls sideways);
  - badges;
  - notices (info, success, warning, error);
  - cards;
  - empty states.
- R10.17 Every interactive element shall show a visible focus ring, have a target at least 40 px tall in the console and 44 px in the portal, and change state on hover within 150 to 200 ms. Under `prefers-reduced-motion: reduce`, transitions are removed.

### 4.6 Portal

- R10.18 The portal shall have a top bar holding a logo slot (the tenant name until branding exists), the tenant's menu as tabs, the signed-in user, the theme switch and Sign out. Below 700 px the menu folds behind a button.
- R10.19 Portal pages shall use a 1200 px content width, larger key figures (34 px), 14 px card corners on widget frames, and more space between widgets than the console's builder preview.
- R10.20 Chart widgets shall take their series colours from `--tessera-series-*`, and axis, grid and label colours from the tokens, in both themes.

## 5. Design

### 5.1 Files

- `apps/web/app/tokens.css`: both themes, new tokens; the base element styles move here from page stylesheets where they repeat.
- `apps/web/app/layout.tsx`: loads the fonts, reads the theme cookie, sets `data-theme` and the font variables on `<html>`.
- `apps/web/lib/theme.ts`: the cookie name, parsing and the server read, with unit tests.
- `apps/web/components/theme-switch.tsx`: the switch, shared by both apps. It writes the cookie, sets `data-theme` on `<html>` at once, and calls `router.refresh()`.
- `apps/web/components/admin/shell/`:
  - `sidebar.tsx` (the grouped list, `aria-current`, the phone panel);
  - `title-bar.tsx`;
  - `admin-nav.ts` (the groups of R10.11 as data, with a unit test that every existing link is in exactly one group).
- `apps/web/app/admin/layout.tsx`: uses the shell; the flat `SECTIONS` list becomes `admin-nav.ts`.
- Every console stylesheet listed in section 3, restyled to the tokens.
- `apps/web/app/(portal)/portal.css` and the portal layout: the top bar and the spacious layout.
- `packages/widgets/src/widgets/frame.tsx`: `CHART_COLOURS` become the `--tessera-series-*` variables, with fallbacks; the frame's fallbacks become the dark values.
- `apps/web/app/tokens.test.ts`: the contrast test of R10.4, and a test that every `var(--tessera-…)` used in `apps/web` and `packages/widgets` is defined in both themes.
- `e2e/theme.spec.ts`, `e2e/gate-10.spec.ts`, `e2e/gate-10.run.ts`, and `pnpm gate:10`.

No new package: `next/font` ships with Next.js. Self-hosting the fonts adds two font families of about 200 kB to the build output.

### 5.2 Token sketch (dark)

```css
:root {
  --tessera-font: var(--font-plex-sans), system-ui, sans-serif;
  --tessera-font-heading: var(--tessera-font);
  --tessera-font-mono: var(--font-plex-mono), ui-monospace, monospace;
  --tessera-background: #121212;
  --tessera-surface: #1a1a1a;
  --tessera-surface-raised: #222222;
  --tessera-border: #2e2e2e;
  --tessera-border-strong: #3d3d3d;
  --tessera-text: #ededed;
  --tessera-text-muted: #a6a6a6;
  --tessera-text-subtle: #8c8c8c;
  --tessera-accent: #f5b544;
  --tessera-accent-soft: rgba(245, 181, 68, 0.13);
  --tessera-accent-text: #1a1206;
  --tessera-success: #6ee7a0;
  --tessera-success-bg: rgba(110, 231, 160, 0.11);
  --tessera-danger: #ff8a7a;
  --tessera-danger-bg: rgba(255, 138, 122, 0.12);
  --tessera-warning-text: #f5b544;
  --tessera-warning-bg: rgba(245, 181, 68, 0.12);
  --tessera-radius: 4px;
  --tessera-radius-small: 3px;
  --tessera-row-height: 40px;
}
```

The light theme uses warm off-white surfaces (`#FAFAF8` and `#FFFFFF`), text `#1C1B19`, and a darker amber (`#9A5B00`) for the accent text and links so it passes 4.5:1 on white. The amber fill on the primary button stays `#F5B544` with dark text. Exact light values are fixed in T10.1, against the contrast test.

### 5.3 Theme switch flow

```
click → document.documentElement.dataset.theme = next
      → document.cookie = 'tessera-theme=next; Max-Age=31536000; Path=/; SameSite=Lax'
      → router.refresh()  (server components re-render with the cookie)
```

### 5.4 Tests that change

End-to-end tests that find a console link through the top bar find it the same way in the sidebar, because the link texts and `aria-label="Admin sections"` stay. At phone width the tests open the menu button first; only `e2e/theme.spec.ts` and the gate run at phone width. Gate evidence screenshots for earlier specs will look different when they are next run. That's expected and is not a regression.

### 5.5 Build notes (agent-added, 2026-12-20)

- `--tessera-accent` is the accent for text, links, borders and marks; filled primary buttons use the new `--tessera-accent-fill` and `--tessera-accent-fill-text`, which stay bright amber with dark text in both themes. This is how open question 1's answer is built.
- Also new: `--tessera-info` and `--tessera-info-bg`, `--tessera-overlay`, `--tessera-shadow-raised`, `--tessera-control-height`, `--tessera-radius-card` and `--tessera-transition`. Muted text, subtle text and the strong border differ a little from the sketch in 5.2, so every pair passes the contrast test.
- `gridPlacement` also returns `--tessera-cell-rows`, the widget's height in rows. Below 700 px the portal grid stacks widgets in one column with that height; a filter bar takes the height its controls need. The token coverage test allows this one per-element variable.
- `portal.css` is also loaded by the console's builder and approval screens, so the spacious portal rules are scoped to `.tessera-portal`; widget frames take 14 px corners and 24 px padding there with `!important` to beat the frame's inline styles.
- Chart axis, grid, tooltip and series colours are set in the widget props from the tokens, so the builder preview follows the theme as well as the portal.
- Every console table sits in a `.tableWrap` box that scrolls sideways; a bare table still scrolls in its own box below 700 px.
- After sign-out on a tenant host the console shows its "Sign in to … first" link, as before; `e2e/theme.spec.ts` checks for that link.

## 6. Tasks

- [x] T10.1 Tokens for both themes, fonts through `next/font`, the theme cookie and switch, and the contrast and token-coverage tests (R10.1 to R10.10).
- [x] T10.2 Console shell: the grouped sidebar with the phone panel, the header and the title bar (R10.11 to R10.15). Tests: the navigation data test, component tests for `aria-current` and the panel's focus and Escape handling.
- [x] T10.3 Building blocks in the admin stylesheet (R10.16, R10.17), then each console stylesheet restyled to them: admin, forms and the JSON schema form first, then sources, records, review, mapping editor, roles, assistant and builder.
- [x] T10.4 Portal top bar and spacious layout, and widget frames and chart series on the tokens (R10.18 to R10.20).
- [x] T10.5 `e2e/theme.spec.ts` (switch, reload, new sign-in, phone width), and fixes to existing tests if any need them.
- [x] T10.6 Gate 10: the runner, the spec and `pnpm gate:10`, with screenshots in both themes and the contrast report.

T10.1 comes first. T10.2, T10.3 and T10.4 can then run in parallel, as they touch separate files. T10.5 and T10.6 come last. The product owner may ask for the whole spec to land as one commit, as with Spec 09.

## 7. Test plan

- Unit:
  - contrast ratios and token coverage (`tokens.test.ts`);
  - theme cookie parsing;
  - navigation groups;
  - the sidebar's `aria-current` and phone panel.
- End to end:
  - `e2e/theme.spec.ts`;
  - the whole existing suite, unchanged apart from section 5.4.
- Gate screenshots, in both themes:
  - the console screens Sources, Entity type form, Metric form, Import and Audit log;
  - the portal pages Overview and By region from the demo seed (agent-added: the civil engineering bundle is not in a fresh demo seed, and its page is imported as a draft the portal does not show);
  - at 1440 px, plus the Sources screen and one portal page at 390 px.

## 8. Open questions

- [x] 1. Light theme accent: a darker amber for text and links (`#9A5B00`), keeping the bright amber only for filled buttons, as proposed in 5.2? (Product owner) Answered 2026-12-20: yes, `#9A5B00` for text and links; bright amber only for filled buttons.
- [x] 2. Should the console sidebar also collapse to a narrow strip on desktop, or always show its labels? Proposed: always show labels, since there are no icons to fall back on. (Product owner) Answered 2026-12-20: always show labels.
- [x] 3. The portal's logo slot shows the tenant name until branding is specified. Should tenant branding (logo upload, accent colour) be the next spec? (Product owner) Answered 2026-12-20: yes, tenant branding is the next spec.
- [x] 4. Land as one commit, like Spec 09, or one commit per task? (Product owner) Answered 2026-12-20: one commit, like Spec 09.

## 9. Change log

| Date       | Change                                                        | By            |
| ---------- | ------------------------------------------------------------- | ------------- |
| 2026-12-20 | Drafted from direction C of the design samples                | Agent         |
| 2026-12-20 | Approved with the proposed answers to the four open questions | Product owner |
| 2026-12-20 | Built (T10.1 to T10.6); build notes in 5.5                    | Agent         |
