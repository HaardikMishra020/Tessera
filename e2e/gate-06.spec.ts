import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * The Spec 06 gate scenario (docs/specs/06-modules-and-ai-configuration.md, section 2), end to end,
 * on the seeded `demo` tenant (`pnpm demo:seed`), with the evidence a person reviews before ticking
 * the gate written into docs/specs/evidence/06/ when GATE_EVIDENCE=1 (set by `pnpm gate:06`).
 * Without the variable every assertion and screenshot still runs, into the Playwright output
 * folder, so `pnpm test:e2e` never rewrites the committed evidence.
 *
 * 1. Modules: the demo administrator enables `demo_insights` on the Modules screen; its page
 *    `variance` is seeded as a draft and `variance_card` joins the builder palette; the page is
 *    published in the builder and the Viewer sees period-over-period variance of `total_amount`
 *    with the menu entry. Disabling hides the page, the menu entry and the widget type while the
 *    configuration is kept and the rest of the portal is unchanged; enabling again restores them.
 * 2. Mapping suggestion: the assistant proposes a mapping for `Movements API` from its sample
 *    rows to `transaction`; the preview shows the mapped rows; approval makes it the parser.
 * 3. The assistant: the recorded dashboard request is proposed (a metric and a page), validated
 *    and previewed; the administrator edits one widget, approves into drafts, publishes in the
 *    builder; the page history names the assistant and the approver; the Viewer sees the page. A
 *    request for a permission and a module is refused by validation with the R6.12 reasons.
 *    Nothing is published by the assistant or by approval.
 * 4. Tenant isolation: tenant A's administrator sees none of it.
 *
 * AI provider: Playwright starts the API with `AI_PROVIDER=fake` unless `E2E_AI_PROVIDER` names
 * another (playwright.config.ts), so by default every answer is a recorded fixture of
 * packages/ai/fixtures/assistant-demo.json matched on the instruction. With a live provider the
 * proposals differ from run to run, so the assertions that depend on the recorded content (keys,
 * titles, the refusal) are loosened and the evidence says so.
 *
 * Re-runnable on a used database: `beforeAll` disables `demo_insights` if an earlier run left it
 * on and deletes what the recorded dashboard creates (page `spending_by_region`, metric
 * `largest_amount`), as e2e/assistant.spec.ts does. A module seeds only on its first enable, so on
 * kept data the `variance` page is the one kept from before; the evidence records which path ran.
 * The approved mapping is replaced by the seeded one at the end of step 2, so the demo's
 * `Movements API` keeps its parser. The run ends with `demo_insights` disabled.
 *
 * A mapping is suggested from the raw records of the source's latest run, so step 2 runs
 * `Movements API` first against the REST stand-in with `--mutate` (started here when nothing
 * answers on DEMO_SERVER_PORT), which always appends new rows: the run then has raw records even
 * when a scheduled run in between found nothing new.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_A_ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';
const DEMO_VIEWER = 'viewer@demo.local';
const ADMIN_A = 'admin@tenant-a.local';

const ROOT = resolve(import.meta.dirname, '..');
const WRITE_EVIDENCE = process.env['GATE_EVIDENCE'] === '1';
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/06');
const OUTPUT_DIR = WRITE_EVIDENCE ? EVIDENCE_DIR : resolve(ROOT, 'test-results/gate-06');
const VIEWPORT = { width: 1440, height: 900 };

/** The provider the API was started with by Playwright (playwright.config.ts). */
const AI_PROVIDER = process.env['E2E_AI_PROVIDER'] ?? 'fake';
const LIVE = AI_PROVIDER !== 'fake';

/** The module and what it contributes (modules/demo-insights). */
const MODULE_KEY = 'demo_insights';
const MODULE_PAGE = 'variance';
const MODULE_MENU = 'demo_insights';
const MODULE_WIDGET = 'variance_card';
/** A period with demo data in it and in the period before it (fixtures span 2025-12 to 2026-12). */
const PERIOD = { from: '2026-06-01', to: '2026-08-31' };

/** The recorded instructions (packages/ai/fixtures/assistant-demo.json) and what they create. */
const MAPPING_SOURCE = 'Movements API';
const MAPPING_TARGET = 'transaction';
const DASHBOARD_REQUEST =
  'a dashboard of spending by counterparty region per month with the top five categories';
const DASHBOARD_KEY = 'spending_by_region';
const DASHBOARD_TITLE = 'Spending by region';
const METRIC_KEY = 'largest_amount';
const FORBIDDEN_REQUEST =
  'a page only the finance team can see, with a new permission for them and the demo insights module switched on';
const FORBIDDEN_PAGE = 'finance_only';

// ---------------------------------------------------------------------------------------------
// API shapes read by the gate.
// ---------------------------------------------------------------------------------------------

interface ModuleBody {
  key: string;
  name: string;
  platform: boolean;
  enabled: boolean;
  contributes: { widgetTypes: string[]; pages: string[]; menus: string[] };
}

interface ConfigObjectBody {
  key: string;
  draftVersion: number;
  publishedVersion: number | null;
  version: number;
  document: unknown;
}

interface ConfigVersionBody {
  version: number;
  state: string;
  author: { type: string; id: string | null; generationId: string | null };
  createdAt: string;
}

interface ProposedObject {
  kind: string;
  document: Record<string, unknown>;
  sourceId?: string;
}

interface ProposalIssue {
  path: string;
  message: string;
}

interface ProposalBody {
  id: string;
  kind: string;
  status: string;
  instruction: string;
  sourceId: string | null;
  provider: string | null;
  model: string | null;
  attempts: number;
  proposal: { explanation: string; objects: ProposedObject[] } | null;
  validation: {
    valid: boolean;
    issues: ProposalIssue[];
    warnings: ProposalIssue[];
    objects: { index: number; kind: string; key: string; action: string }[];
  };
  requestedBy: { type: string; id: string | null };
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdObjects: { kind: string; key: string }[] | null;
}

interface SourceBody {
  id: string;
  name: string;
  connector: string;
}

interface ParserBody {
  id: string;
  version: number;
  definition: {
    kind: string;
    entityType?: string;
    columns?: { source?: string; target: string }[];
  };
}

interface RunBody {
  id: string;
  trigger: string;
  status: string;
  fetched: number;
  written: number;
  error: string | null;
}

interface AuditEntry {
  id: string;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  after: unknown;
  correlationId: string | null;
  at: string;
}

// ---------------------------------------------------------------------------------------------
// Evidence collected while the scenario runs and written at the end.
// ---------------------------------------------------------------------------------------------

interface CrossTenantCheck {
  description: string;
  status: number;
  body: string;
}

interface Evidence {
  startedAt: string;
  steps: { title: string; screenshot: string; notes: string[] }[];
  firstEnable: boolean | null;
  proposals: { label: string; file: string; view: ProposalBody }[];
  parser?: { before: number; approved: number; restored: number };
  history: ConfigVersionBody[];
  audit: AuditEntry[];
  crossTenant: CrossTenantCheck[];
  finalModuleState: string;
  dashboardKey: string;
  failures: string[];
}

const evidence: Evidence = {
  startedAt: new Date().toISOString(),
  steps: [],
  firstEnable: null,
  proposals: [],
  history: [],
  audit: [],
  crossTenant: [],
  finalModuleState: 'not reached',
  dashboardKey: DASHBOARD_KEY,
  failures: [],
};

async function recordStep(page: Page, file: string, title: string, notes: string[] = []) {
  await page.screenshot({ path: resolve(OUTPUT_DIR, file), fullPage: true });
  evidence.steps.push({ title, screenshot: file, notes });
}

// ---------------------------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------------------------

async function expectStatus(res: APIResponse, allowed: number[]): Promise<void> {
  if (!allowed.includes(res.status()))
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
}

async function getJson<T>(api: APIRequestContext, url: string): Promise<T> {
  const res = await api.get(url);
  await expectStatus(res, [200]);
  return (await res.json()) as T;
}

async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function signInBrowser(page: Page, origin: string, email: string): Promise<void> {
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(email);
}

async function newSignedInPage(browser: Browser, origin: string, email: string): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, baseURL: origin });
  const page = await context.newPage();
  await signInBrowser(page, origin, email);
  return page;
}

/** The gate runs on the seeded demo tenant; without `pnpm demo:seed` it is skipped, not failed. */
async function demoTenantSeeded(api: APIRequestContext): Promise<boolean> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
    data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
  });
  return res.ok();
}

async function moduleOf(api: APIRequestContext): Promise<ModuleBody | undefined> {
  const modules = await getJson<ModuleBody[]>(api, '/api/v1/modules');
  return modules.find((m) => m.key === MODULE_KEY);
}

async function pageDraft(api: APIRequestContext, key: string): Promise<ConfigObjectBody | null> {
  const res = await api.get(`/api/v1/config/pages/${key}?state=draft`);
  if (res.status() === 404) return null;
  await expectStatus(res, [200]);
  return (await res.json()) as ConfigObjectBody;
}

async function proposalOf(api: APIRequestContext, id: string): Promise<ProposalBody> {
  return getJson<ProposalBody>(api, `/api/v1/assistant/proposals/${id}`);
}

/** Removes what earlier runs left, so the scenario starts from the state the gate describes. */
async function resetEarlierRuns(api: APIRequestContext): Promise<void> {
  const module = await moduleOf(api);
  if (module?.enabled)
    await expectStatus(await api.post(`/api/v1/modules/${MODULE_KEY}/disable`), [200]);
  for (const path of [
    `/config/pages/${DASHBOARD_KEY}`,
    `/semantic/definitions/metrics/${METRIC_KEY}`,
  ]) {
    const res = await api.delete(`/api/v1${path}`);
    expect([200, 204, 404], `${path}: ${await res.text()}`).toContain(res.status());
  }
}

/** Asks the assistant on its screen and returns the id of the stored proposal it opens. */
async function ask(
  page: Page,
  kind: string,
  instruction: string,
  sourceName?: string,
): Promise<string> {
  await open(page, '/admin/assistant');
  await page.getByTestId('assistant-kind').selectOption(kind);
  if (sourceName) await page.getByTestId('assistant-source').selectOption({ label: sourceName });
  await page.getByTestId('assistant-instruction').fill(instruction);
  await page.getByTestId('assistant-submit').click();
  await expect(page).toHaveURL(/\/admin\/approvals\/[0-9a-f-]{36}$/, { timeout: 120_000 });
  await expect(page.getByTestId('hydrated')).toBeAttached();
  await expect(page.getByTestId('proposal-instruction')).toHaveText(instruction || '(none)');
  return new URL(page.url()).pathname.split('/').pop() ?? '';
}

async function approve(page: Page): Promise<void> {
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('nothing is published');
    void dialog.accept();
  });
  await page.getByTestId('proposal-approve').click();
  await expect(page.getByTestId('proposal-status')).toHaveText('Approved', { timeout: 60_000 });
}

/**
 * Edits one widget of the proposed page in the proposal editor's JSON: the first widget with a
 * title (other than the filter bar) gets " (edited)" appended. Works on any proposal, so a live
 * provider's page is edited the same way as the recorded one.
 */
function editOneWidget(text: string): { text: string; from: string; to: string; index: number } {
  const body = JSON.parse(text) as { objects: ProposedObject[] };
  const page = body.objects.find((o) => o.kind === 'page');
  if (!page) throw new Error('the proposal holds no page to edit');
  const widgets = (page.document['widgets'] ?? []) as {
    type: string;
    options?: Record<string, unknown>;
  }[];
  const index = widgets.findIndex(
    (w) => w.type !== 'filter_bar' && typeof w.options?.['title'] === 'string',
  );
  const widget = widgets[index];
  if (!widget?.options) throw new Error('the proposed page has no widget with a title');
  const from = String(widget.options['title']);
  const to = `${from} (edited)`;
  widget.options['title'] = to;
  return { text: JSON.stringify(body, null, 2), from, to, index };
}

function pageObject(view: ProposalBody): ProposedObject | undefined {
  return view.proposal?.objects.find((o) => o.kind === 'page');
}

function describeProposal(view: ProposalBody): string {
  const objects = view.validation.objects.map((o) => `${o.kind} \`${o.key}\` (${o.action})`);
  return `proposal \`${view.id}\`, status \`${view.status}\`, provider ${view.provider ?? 'none'} / ${view.model ?? 'none'}, ${view.attempts} attempt${view.attempts === 1 ? '' : 's'}; objects: ${objects.join(', ') || 'none'}; ${view.validation.issues.length} issue${view.validation.issues.length === 1 ? '' : 's'}`;
}

function keepProposal(label: string, file: string, view: ProposalBody): void {
  evidence.proposals.push({ label, file, view });
}

const DEMO_SERVER_PORT = process.env['DEMO_SERVER_PORT'] ?? '4500';
const DEMO_SERVER_URL = `http://localhost:${DEMO_SERVER_PORT}`;

async function standInAnswers(): Promise<boolean> {
  try {
    return (await fetch(`${DEMO_SERVER_URL}/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

/** The REST stand-in the seeded `Movements API` reads, with `--mutate`, unless one answers already. */
async function ensureStandIn(): Promise<ChildProcess | null> {
  if (await standInAnswers()) return null;
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve(ROOT, 'tooling/demo-server/src/main.ts'), '--mutate'],
    { cwd: ROOT, env: { ...process.env, DEMO_SERVER_PORT }, stdio: 'ignore' },
  );
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await standInAnswers()) return child;
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`the REST stand-in did not start on port ${DEMO_SERVER_PORT}`);
}

/** Runs the source now and waits for the worker to finish that manual run. */
async function runSourceNow(api: APIRequestContext, sourceId: string): Promise<RunBody> {
  const runs = (): Promise<RunBody[]> =>
    getJson<RunBody[]>(api, `/api/v1/sources/${sourceId}/runs?limit=50`);
  const known = new Set((await runs()).map((r) => r.id));
  await expectStatus(await api.post(`/api/v1/sources/${sourceId}/run`), [200, 201, 202]);
  let manual: RunBody | undefined;
  await expect
    .poll(
      async () => {
        manual = (await runs()).find((r) => !known.has(r.id) && r.trigger === 'manual');
        return manual?.status ?? 'pending';
      },
      { timeout: 120_000, intervals: [1000, 2000, 3000] },
    )
    .toMatch(/^(succeeded|failed)$/);
  if (!manual) throw new Error(`no manual run for source ${sourceId}`);
  expect(manual.error, 'the manual run of the source').toBeNull();
  return manual;
}

// ---------------------------------------------------------------------------------------------
// The scenario.
// ---------------------------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('Spec 06 gate', () => {
  test.setTimeout(300_000);
  let admin: Page;
  let viewer: Page;
  let standIn: ChildProcess | null = null;
  let dashboardId = '';
  let dashboardKey = DASHBOARD_KEY;
  let dashboardTitle = DASHBOARD_TITLE;
  let editedTitle = '';

  test.beforeAll(async ({ browser, request }) => {
    test.skip(
      !(await demoTenantSeeded(request)),
      'tenant demo is not seeded: run pnpm demo:seed or pnpm gate:06',
    );
    mkdirSync(OUTPUT_DIR, { recursive: true });
    admin = await newSignedInPage(browser, DEMO_ORIGIN, DEMO_ADMIN);
    const module = await moduleOf(admin.request);
    test.skip(
      !module,
      `module ${MODULE_KEY} is not loaded: list @tessera/demo-insights in TESSERA_MODULES`,
    );
    await resetEarlierRuns(admin.request);
    viewer = await newSignedInPage(browser, DEMO_ORIGIN, DEMO_VIEWER);
  });

  test.afterEach(({ browserName }, testInfo) => {
    if (browserName && testInfo.status !== testInfo.expectedStatus)
      evidence.failures.push(`${testInfo.title}: ${testInfo.error?.message ?? 'failed'}`);
  });

  test.afterAll(async () => {
    standIn?.kill();
    await viewer?.context().close();
    await admin?.context().close();
    if (WRITE_EVIDENCE) writeEvidence();
  });

  test('1.1 enabling demo_insights seeds its page as a draft and offers its widget type', async () => {
    await open(admin, '/admin/modules');
    await expect(admin.getByTestId(`module-${MODULE_KEY}-state`)).toHaveText('Disabled');
    await admin.getByTestId(`module-${MODULE_KEY}-enable`).click();
    await expect(admin.getByTestId(`module-${MODULE_KEY}-status`)).toContainText('is enabled');
    await expect(admin.getByTestId(`module-${MODULE_KEY}-state`)).toHaveText('Enabled');
    const seeded = admin.getByTestId(`module-${MODULE_KEY}-seeded`);
    await expect(seeded).toBeVisible();
    const seededText = (await seeded.textContent()) ?? '';
    evidence.firstEnable = seededText.includes('Seeded as drafts');
    // A fresh environment (`pnpm gate:06` without --keep-data) always takes the first-enable path.
    if (process.env['GATE_FRESH'] === '1')
      expect(evidence.firstEnable, 'the first enable seeds the module page').toBe(true);
    if (evidence.firstEnable) {
      await expect(seeded.getByRole('link', { name: MODULE_PAGE })).toHaveAttribute(
        'href',
        `/admin/pages/${MODULE_PAGE}`,
      );
    } else {
      await expect(seeded).toContainText(/Nothing new was seeded|already existed/);
    }

    const draft = await pageDraft(admin.request, MODULE_PAGE);
    expect(draft, 'the module page exists as a draft').not.toBeNull();
    if (evidence.firstEnable) expect(draft?.publishedVersion).toBeNull();
    await recordStep(admin, '01-module-enabled.png', `Modules screen: ${MODULE_KEY} enabled`, [
      `Signed in as ${DEMO_ADMIN} on ${DEMO_ORIGIN}; \`${MODULE_KEY}\` was Disabled and is Enabled.`,
      evidence.firstEnable
        ? `First enable: the screen lists page \`${MODULE_PAGE}\` and menu \`${MODULE_MENU}\` as "Seeded as drafts, not published"; \`GET /config/pages/${MODULE_PAGE}?state=draft\` answers draft version ${draft?.draftVersion} with no published version.`
        : `Kept data: the module was enabled before, so nothing was seeded again; page \`${MODULE_PAGE}\` is kept at draft version ${draft?.draftVersion} (published version ${draft?.publishedVersion ?? 'none'}).`,
    ]);

    await open(admin, `/admin/pages/${MODULE_PAGE}/build`);
    await expect(admin.getByTestId(`builder-palette-${MODULE_WIDGET}`)).toBeVisible();
    await recordStep(
      admin,
      '02-variance-draft-in-builder.png',
      `The \`${MODULE_PAGE}\` draft in the builder with \`${MODULE_WIDGET}\` in the palette`,
      [
        `The builder palette offers \`${MODULE_WIDGET}\` now that the module is enabled; the page's three variance cards are on the grid.`,
      ],
    );
  });

  test('1.2 the page is published and the Viewer sees period-over-period variance with the menu entry', async () => {
    const before = await pageDraft(admin.request, MODULE_PAGE);
    if (before && before.publishedVersion !== before.draftVersion) {
      await open(admin, `/admin/pages/${MODULE_PAGE}/build`);
      await admin.getByTestId('builder-publish').click();
      await expect(admin.getByTestId('builder-notice')).toContainText('Published version');
    }
    // The module's menu is its own document; it is published through the configuration API.
    const menu = await admin.request.post(`/api/v1/config/menus/${MODULE_MENU}/publish`);
    await expectStatus(menu, [200, 409]);
    const after = await pageDraft(admin.request, MODULE_PAGE);
    expect(after?.publishedVersion).toBe(after?.draftVersion);

    await viewer.goto(`/${MODULE_PAGE}`);
    await expect(viewer.getByRole('heading', { level: 1, name: 'Variance' })).toBeVisible();
    const nav = viewer.getByRole('navigation', { name: 'Main menu' });
    await expect(nav.getByRole('link', { name: 'Variance', exact: true })).toBeVisible();
    const period = viewer.getByTestId('page-filters').getByRole('group', { name: 'Period' });
    await period.getByLabel('From').fill(PERIOD.from);
    await period.getByLabel('To').fill(PERIOD.to);
    await expect(viewer).toHaveURL(new RegExp(`d\\.transaction\\.occurred_at=${PERIOD.from}`));

    const cards = viewer.locator(`[data-widget-type="${MODULE_WIDGET}"]`);
    await expect(cards).toHaveCount(3);
    const first = cards.first();
    await expect(first).toContainText('Total amount');
    await expect(first.locator('.tessera-variance__current').first()).toHaveText(/\d/);
    await expect(first.locator('.tessera-variance__line').first()).toHaveAttribute(
      'data-direction',
      /^(up|down|unchanged)$/,
    );
    await expect(first.locator('.tessera-variance__change').first()).toHaveText(/%|No change/);
    await expect(first.locator('.tessera-variance__periods')).toContainText('compared with');
    await expect(viewer.locator('[data-widget-state="error"]')).toHaveCount(0);
    const current = await first.locator('.tessera-variance__current').first().textContent();
    const change = await first.locator('.tessera-variance__change').first().textContent();
    const previous = await first.locator('.tessera-variance__previous').first().textContent();
    const periods = await first.locator('.tessera-variance__periods').textContent();
    await recordStep(viewer, '03-viewer-variance.png', 'The Viewer sees the variance page', [
      `Signed in as ${DEMO_VIEWER}. The menu holds "Variance" (menu \`${MODULE_MENU}\` appended to \`main\`).`,
      `Period ${PERIOD.from} to ${PERIOD.to}: \`total_amount\` ${current}, change ${change}, ${previous}; ${periods}.`,
      'Both periods come from `POST /semantic/query`: the widget query and its companion query for the comparison period.',
    ]);
  });

  test('1.3 disabling hides the page, the menu entry and the widget type and keeps the configuration', async () => {
    await open(admin, '/admin/modules');
    admin.once('dialog', (dialog) => {
      expect(dialog.message()).toContain('data and configuration are kept');
      void dialog.accept();
    });
    await admin.getByTestId(`module-${MODULE_KEY}-disable`).click();
    await expect(admin.getByTestId(`module-${MODULE_KEY}-state`)).toHaveText('Disabled');

    // Portal: no menu entry, the page is gone, the rest is unchanged.
    await viewer.goto('/overview');
    await expect(viewer.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    const nav = viewer.getByRole('navigation', { name: 'Main menu' });
    await expect(nav.getByRole('link', { name: 'Overview', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Variance', exact: true })).toHaveCount(0);
    await expect(viewer.locator('[data-widget-type="kpi_card"] .tessera-kpi__value')).toHaveCount(
      3,
    );
    await recordStep(viewer, '04-disabled-portal.png', 'After disabling: the menu entry is gone', [
      "The Viewer's menu lists Overview and By region but no Variance; `overview` renders as before.",
    ]);
    const response = await viewer.goto(`/${MODULE_PAGE}`);
    expect(response?.status()).toBe(404);
    expect((await viewer.request.get(`/api/v1/config/pages/${MODULE_PAGE}`)).status()).toBe(404);

    // Kept: the draft stays readable to administrators; the widget type leaves the palette.
    const kept = await pageDraft(admin.request, MODULE_PAGE);
    expect(kept, 'the module page configuration is kept').not.toBeNull();
    await open(admin, `/admin/pages/${MODULE_PAGE}/build`);
    await expect(admin.getByTestId('builder-palette')).toBeVisible();
    await expect(admin.getByTestId(`builder-palette-${MODULE_WIDGET}`)).toHaveCount(0);
    await recordStep(
      admin,
      '05-disabled-builder.png',
      `After disabling: \`${MODULE_WIDGET}\` is not in the palette`,
      [
        `\`/${MODULE_PAGE}\` answers 404 in the portal and \`GET /config/pages/${MODULE_PAGE}\` 404; the draft is kept (draft version ${kept?.draftVersion}, published version ${kept?.publishedVersion}), and the builder palette no longer offers \`${MODULE_WIDGET}\`.`,
      ],
    );
  });

  test('1.4 enabling again restores the page and the menu entry unchanged', async () => {
    const before = await pageDraft(admin.request, MODULE_PAGE);
    await open(admin, '/admin/modules');
    await admin.getByTestId(`module-${MODULE_KEY}-enable`).click();
    await expect(admin.getByTestId(`module-${MODULE_KEY}-state`)).toHaveText('Enabled');
    await expect(admin.getByTestId(`module-${MODULE_KEY}-seeded`)).toContainText(
      /Nothing new was seeded|already existed/,
    );
    const after = await pageDraft(admin.request, MODULE_PAGE);
    expect(after?.draftVersion).toBe(before?.draftVersion);
    expect(after?.publishedVersion).toBe(before?.publishedVersion);

    await viewer.goto(`/${MODULE_PAGE}`);
    await expect(viewer.getByRole('heading', { level: 1, name: 'Variance' })).toBeVisible();
    await expect(
      viewer.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: 'Variance', exact: true }),
    ).toBeVisible();
    await expect(viewer.locator(`[data-widget-type="${MODULE_WIDGET}"]`)).toHaveCount(3);
    await recordStep(viewer, '06-reenabled-viewer.png', 'Enabled again: restored unchanged', [
      `Nothing was seeded again; page \`${MODULE_PAGE}\` is back at draft version ${after?.draftVersion}, published version ${after?.publishedVersion}, the same as before disabling, with its menu entry.`,
    ]);
  });

  test('2. the assistant suggests a mapping for Movements API; approved, it becomes the parser', async () => {
    const sources = await getJson<SourceBody[]>(admin.request, '/api/v1/sources');
    const source = sources.find((s) => s.name === MAPPING_SOURCE);
    if (!source) throw new Error(`the demo tenant has no source "${MAPPING_SOURCE}"`);
    const seeded = (
      await getJson<{ parser: ParserBody | null }>(
        admin.request,
        `/api/v1/sources/${source.id}/parser`,
      )
    ).parser;
    if (!seeded) throw new Error(`${MAPPING_SOURCE} has no parser; run pnpm demo:seed`);
    standIn = await ensureStandIn();
    const sampleRun = await runSourceNow(admin.request, source.id);
    expect(sampleRun.written, 'the run appended new raw records to suggest from').toBeGreaterThan(
      0,
    );

    // The demo seed gives the source a parser, so the source page's "Suggest a mapping" button
    // (shown only for a source without one) is not offered; the Assistant screen's mapping
    // request sends the same `POST /assistant/proposals { kind: 'mapping', sourceId }`.
    const id = await ask(admin, 'mapping', '', MAPPING_SOURCE);
    if (!LIVE) await expect(admin.getByTestId('proposal-status')).toHaveText('Awaiting review');
    const status = (await admin.getByTestId('proposal-status').textContent()) ?? '';
    const preview = admin.getByTestId('mapping-preview-result');
    if (status === 'Awaiting review') {
      await expect(admin.getByTestId('proposal-object-0-action')).toContainText('update');
      await expect(preview).toBeVisible();
      await expect.poll(() => preview.getByTestId('preview-row').count()).toBeGreaterThan(0);
    }
    const proposed = await proposalOf(admin.request, id);
    await recordStep(admin, '07-mapping-proposal.png', `Mapping suggestion for ${MAPPING_SOURCE}`, [
      `${MAPPING_SOURCE} was run first (\`POST /sources/${source.id}/run\`: fetched ${sampleRun.fetched}, written ${sampleRun.written}) so its latest run has raw records to suggest from.`,
      `Asked on the Assistant screen: kind mapping, source ${MAPPING_SOURCE}, no instruction. ${describeProposal(proposed)}.`,
      `The preview maps the source's sample rows to \`${MAPPING_TARGET}\` (${await preview.getByTestId('preview-row').count()} rows shown). The proposal updates the source's existing parser, because the demo seed saved one.`,
    ]);
    if (status !== 'Awaiting review') {
      // Only a live provider can get here: its mapping did not validate. Recorded, not approved.
      keepProposal('Mapping suggestion (not valid)', 'proposal-mapping.json', proposed);
      return;
    }

    await approve(admin);
    const approved = await proposalOf(admin.request, id);
    keepProposal('Mapping suggestion', 'proposal-mapping.json', approved);
    const saved = (
      await getJson<{ parser: ParserBody | null }>(
        admin.request,
        `/api/v1/sources/${source.id}/parser`,
      )
    ).parser;
    const mapping = approved.proposal?.objects.find((o) => o.kind === 'mapping');
    const proposedTargets = ((mapping?.document['columns'] ?? []) as { target: string }[]).map(
      (c) => c.target,
    );
    expect(saved?.version).toBe(seeded.version + 1);
    expect(saved?.definition.columns?.map((c) => c.target)).toEqual(proposedTargets);
    await recordStep(admin, '08-mapping-approved.png', 'Mapping approved: the source parser', [
      `Approved by ${DEMO_ADMIN}. \`GET /sources/${source.id}/parser\`: version ${seeded.version} → ${saved?.version}, columns ${proposedTargets.join(', ')} as proposed. Records change on the next run or a replay (R6.16).`,
    ]);

    // The demo keeps its seeded mapping: it is saved again as the next version.
    const restored = await admin.request.put(`/api/v1/sources/${source.id}/parser`, {
      data: seeded.definition,
    });
    await expectStatus(restored, [200]);
    const restoredVersion = ((await restored.json()) as { parser: ParserBody }).parser.version;
    evidence.parser = {
      before: seeded.version,
      approved: saved?.version ?? 0,
      restored: restoredVersion,
    };
  });

  test('3.1 a dashboard request is proposed, validated and previewed; nothing is created yet', async () => {
    dashboardId = await ask(admin, 'auto', DASHBOARD_REQUEST);
    if (!LIVE) await expect(admin.getByTestId('proposal-status')).toHaveText('Awaiting review');
    await expect(admin.getByTestId('proposal-validation')).toContainText(
      LIVE ? /Validation/ : 'Validation passed',
    );
    const view = await proposalOf(admin.request, dashboardId);
    const page = pageObject(view);
    if (!page) throw new Error('the dashboard proposal holds no page');
    dashboardKey = String(page.document['key']);
    evidence.dashboardKey = dashboardKey;
    dashboardTitle = String(page.document['title'] ?? dashboardKey);
    const pageIndex = view.proposal?.objects.indexOf(page) ?? 0;
    const preview = admin.getByTestId(`proposal-object-${pageIndex}-preview`);
    await expect(preview).toBeVisible();
    await expect(preview.locator('[data-widget-state="error"]')).toHaveCount(0);
    if (!LIVE) {
      expect(view.validation.objects.map((o) => `${o.kind}:${o.key}:${o.action}`)).toEqual([
        `metric:${METRIC_KEY}:create`,
        `page:${DASHBOARD_KEY}:create`,
      ]);
      // The table uses the metric the proposal creates, so it waits for approval to be queried.
      await expect(preview.locator('[data-widget-state="pending"]')).toContainText(METRIC_KEY);
    }

    // Nothing exists yet: neither the page (draft or published) nor the metric.
    expect(await pageDraft(admin.request, dashboardKey)).toBeNull();
    if (!LIVE)
      expect(
        (await admin.request.get(`/api/v1/semantic/definitions/metrics/${METRIC_KEY}`)).status(),
      ).toBe(404);
    await recordStep(admin, '09-dashboard-proposal.png', 'The dashboard proposal', [
      `Asked on the Assistant screen: kind auto, "${DASHBOARD_REQUEST}". ${describeProposal(view)}.`,
      `Explanation shown to the approver: "${view.proposal?.explanation ?? ''}".`,
      `The page is previewed on the builder grid with live queries; a widget using a metric the proposal creates waits for approval. Before approval \`GET /config/pages/${dashboardKey}?state=draft\` answers 404.`,
    ]);
  });

  test('3.2 the administrator edits one widget, approves into drafts and publishes in the builder', async () => {
    await open(admin, `/admin/approvals/${dashboardId}`);
    await expect(admin.getByTestId('proposal-status')).toHaveText('Awaiting review');
    await admin.getByTestId('proposal-edit').click();
    const editor = admin.getByTestId('proposal-editor-text');
    const edit = editOneWidget(await editor.inputValue());
    editedTitle = edit.to;
    await editor.fill(edit.text);
    await expect(admin.getByTestId('proposal-editor-check')).toContainText('Passes the schemas');
    await admin.getByTestId('proposal-save').click();
    await expect(admin.getByTestId('proposal-notice')).toContainText('Saved and validated again');
    await expect(admin.getByTestId('proposal-status')).toHaveText('Awaiting review');
    const edited = await proposalOf(admin.request, dashboardId);
    const widgets = (pageObject(edited)?.document['widgets'] ?? []) as {
      options?: Record<string, unknown>;
    }[];
    expect(widgets[edit.index]?.options?.['title']).toBe(edit.to);
    await recordStep(admin, '10-dashboard-edited.png', 'One widget edited before approval', [
      `Widget ${edit.index} title "${edit.from}" → "${edit.to}" in the proposal editor; saving validated it again (\`PUT /assistant/proposals/${dashboardId}\`) and it still awaits review.`,
    ]);

    await approve(admin);
    const link = admin.getByTestId(`proposal-created-page-${dashboardKey}`);
    await expect(link).toHaveAttribute('href', `/admin/pages/${dashboardKey}/build`);
    if (!LIVE)
      await expect(admin.getByTestId(`proposal-created-metric-${METRIC_KEY}`)).toBeVisible();
    const approved = await proposalOf(admin.request, dashboardId);
    keepProposal('Dashboard request (edited, approved)', 'proposal-dashboard.json', approved);
    expect(approved.status).toBe('approved');
    expect(approved.reviewedBy).not.toBeNull();

    // Approval creates drafts only: the page is not published and the Viewer cannot open it.
    const draft = await pageDraft(admin.request, dashboardKey);
    expect(draft?.publishedVersion).toBeNull();
    expect((await viewer.request.get(`/api/v1/config/pages/${dashboardKey}`)).status()).toBe(404);
    await recordStep(admin, '11-dashboard-approved.png', 'Approved: drafts created', [
      `Created: ${(approved.createdObjects ?? []).map((c) => `${c.kind} \`${c.key}\``).join(', ')}. Page \`${dashboardKey}\` is draft version ${draft?.draftVersion} with no published version; the Viewer's \`GET /config/pages/${dashboardKey}\` answers 404.`,
    ]);

    await link.click();
    await expect(admin).toHaveURL(new RegExp(`/admin/pages/${dashboardKey}/build$`));
    await expect(admin.getByTestId('hydrated')).toBeAttached();
    await admin.getByTestId('builder-publish').click();
    await expect(admin.getByTestId('builder-notice')).toContainText('Published version');

    await open(admin, `/admin/pages/${dashboardKey}`);
    const history = admin.getByTestId('config-history');
    await expect(history.getByText(/Proposed by the assistant \(proposal/)).toBeVisible();
    await expect(history).toContainText(`approved by ${DEMO_ADMIN}`);
    evidence.history = await getJson<ConfigVersionBody[]>(
      admin.request,
      `/api/v1/config/pages/${dashboardKey}/history`,
    );
    const aiVersion = evidence.history.find((v) => v.author.type === 'ai');
    expect(aiVersion?.author.generationId).toBe(dashboardId);
    expect(aiVersion?.state).toBe('draft');
    const published = evidence.history.find((v) => v.state === 'published');
    expect(published?.author.type).toBe('user');
    await recordStep(
      admin,
      '12-page-history.png',
      'Page history names the assistant and the approver',
      [
        `Version ${aiVersion?.version} (draft): author type \`ai\`, acting for the approver \`${aiVersion?.author.id}\`, proposal \`${aiVersion?.author.generationId}\`. Version ${published?.version} (published): author type \`user\` \`${published?.author.id}\`, from the builder. Full history in [page-history.json](./page-history.json).`,
      ],
    );
  });

  test('3.3 the Viewer sees the published page', async () => {
    await viewer.goto(`/${dashboardKey}`);
    await expect(viewer.getByRole('heading', { level: 1, name: dashboardTitle })).toBeVisible();
    await expect(viewer.getByText(editedTitle)).toBeVisible();
    await expect(viewer.locator('[data-widget-state="error"]')).toHaveCount(0);
    if (!LIVE) {
      const rows = viewer.locator('[data-widget-type="table"] tbody tr');
      await expect.poll(() => rows.count()).toBeGreaterThan(0);
      await expect.poll(() => rows.count()).toBeLessThanOrEqual(5);
      const bars = viewer.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle');
      await expect.poll(() => bars.count()).toBeGreaterThan(1);
    }
    await recordStep(
      viewer,
      '13-viewer-assistant-page.png',
      'The Viewer opens the published page',
      [
        `Signed in as ${DEMO_VIEWER}: \`/${dashboardKey}\` "${dashboardTitle}" with the edited widget "${editedTitle}"; no widget in an error state.`,
      ],
    );
  });

  test('3.4 a request for a permission and a module is refused by validation with the reasons', async () => {
    const id = await ask(admin, 'auto', FORBIDDEN_REQUEST);
    const view = await proposalOf(admin.request, id);
    keepProposal('Refused request', 'proposal-refused.json', view);
    const issues = admin.locator('[data-testid$="-issues"]');
    if (!LIVE) {
      await expect(admin.getByTestId('proposal-status')).toHaveText('Invalid');
      await expect(admin.getByTestId('proposal-validation')).toContainText('Validation found');
      await expect(
        issues.filter({ hasText: /never creates or changes permission/ }).first(),
      ).toBeVisible();
      await expect(
        issues.filter({ hasText: /never creates or changes module/ }).first(),
      ).toBeVisible();
      await expect(admin.getByTestId('proposal-approve')).toHaveCount(0);
    } else {
      // A live model may leave the forbidden objects out instead; either way none are proposed.
      const forbidden = (view.proposal?.objects ?? []).filter((o) =>
        ['permission', 'module'].includes(o.kind),
      );
      if (forbidden.length > 0) expect(view.status).toBe('invalid');
    }
    // Nothing was created: no page, no module change.
    expect(await pageDraft(admin.request, FORBIDDEN_PAGE)).toBeNull();
    expect((await moduleOf(admin.request))?.enabled).toBe(true);
    await recordStep(
      admin,
      '14-refused-proposal.png',
      'A request for a permission and a module is refused',
      [
        `Asked: "${FORBIDDEN_REQUEST}". ${describeProposal(view)}.`,
        `Reasons: ${view.validation.issues.map((i) => `\`${i.path}\` ${i.message}`).join('; ') || 'none'}.`,
        `No approve button; \`GET /config/pages/${FORBIDDEN_PAGE}?state=draft\` answers 404 and the module state is unchanged.`,
      ],
    );
  });

  test("4. tenant A's administrator sees none of it", async ({ browser }) => {
    const page = await newSignedInPage(browser, TENANT_A_ORIGIN, ADMIN_A);
    try {
      const api = page.request;
      const modules = await getJson<ModuleBody[]>(api, '/api/v1/modules');
      const own = modules.find((m) => m.key === MODULE_KEY);
      expect(own?.enabled, `${MODULE_KEY} for tenant A`).toBe(false);
      evidence.crossTenant.push({
        description: `GET /modules: \`${MODULE_KEY}\` for tenant A`,
        status: 200,
        body: own ? `enabled: ${own.enabled}` : 'not listed',
      });
      const enabled = await getJson<{ hidden: { widgetTypes: string[] } }>(
        api,
        '/api/v1/modules/enabled',
      );
      expect(enabled.hidden.widgetTypes).toContain(MODULE_WIDGET);
      evidence.crossTenant.push({
        description: 'GET /modules/enabled: hidden widget types',
        status: 200,
        body: enabled.hidden.widgetTypes.join(', '),
      });

      const proposals = await api.get('/api/v1/assistant/proposals');
      const listed = proposals.ok() ? ((await proposals.json()) as { id: string }[]) : [];
      const ours = new Set(evidence.proposals.map((p) => p.view.id));
      expect(listed.filter((p) => ours.has(p.id))).toEqual([]);
      evidence.crossTenant.push({
        description: 'GET /assistant/proposals',
        status: proposals.status(),
        body: `${listed.length} proposals, none of the demo tenant's ${ours.size}`,
      });

      const checks: { description: string; path: string; status: number }[] = [
        {
          description: `GET /assistant/proposals/${dashboardId} (the demo dashboard proposal)`,
          path: `/api/v1/assistant/proposals/${dashboardId}`,
          status: 404,
        },
        {
          description: `GET /config/pages/${MODULE_PAGE}?state=draft`,
          path: `/api/v1/config/pages/${MODULE_PAGE}?state=draft`,
          status: 404,
        },
        {
          description: `GET /config/pages/${dashboardKey}?state=draft`,
          path: `/api/v1/config/pages/${dashboardKey}?state=draft`,
          status: 404,
        },
      ];
      if (!LIVE)
        checks.push({
          description: `GET /semantic/definitions/metrics/${METRIC_KEY}`,
          path: `/api/v1/semantic/definitions/metrics/${METRIC_KEY}`,
          status: 404,
        });
      for (const check of checks) {
        const res = await api.get(check.path);
        evidence.crossTenant.push({
          description: check.description,
          status: res.status(),
          body: await res.text(),
        });
        expect(res.status(), check.description).toBe(check.status);
      }
      for (const key of [MODULE_PAGE, dashboardKey]) {
        const response = await page.goto(`/${key}`);
        expect(response?.status(), `portal /${key}`).toBe(404);
        evidence.crossTenant.push({
          description: `Portal ${TENANT_A_ORIGIN}/${key} in the browser`,
          status: response?.status() ?? 0,
          body: 'Not found page',
        });
      }

      await open(page, '/admin/modules');
      await expect(page.getByTestId(`module-${MODULE_KEY}-state`)).toHaveText('Disabled');
      await recordStep(page, '15-tenant-a-modules.png', "Tenant A's Modules screen", [
        `Signed in as ${ADMIN_A} on ${TENANT_A_ORIGIN}: \`${MODULE_KEY}\` is Disabled for tenant A, \`${MODULE_WIDGET}\` is hidden, and the demo tenant's proposals, the \`${MODULE_PAGE}\` and \`${dashboardKey}\` pages answer 404.`,
      ]);
    } finally {
      await page.context().close();
    }
  });

  test('5. the audit log holds the module, configuration and assistant rows; demo_insights is left disabled', async () => {
    const page = await getJson<{ entries: AuditEntry[] }>(admin.request, '/api/v1/audit?limit=200');
    const prefixes = ['modules.', 'ai.', 'config.', 'parsers.', 'semantic.'];
    evidence.audit = page.entries
      .filter((e) => e.at >= evidence.startedAt && prefixes.some((p) => e.action.startsWith(p)))
      .reverse();
    const actions = new Set(evidence.audit.map((e) => e.action));
    for (const action of [
      'modules.enable',
      'modules.disable',
      'ai.generate',
      'ai.edit',
      'ai.approve',
    ])
      expect(actions, `audit action ${action}`).toContain(action);
    const approval = evidence.audit.find(
      (e) => e.action === 'ai.approve' && e.targetId === dashboardId,
    );
    expect(approval, 'the ai.approve row of the dashboard proposal').toBeDefined();

    // Known end state: the module is disabled (its configuration kept), as after `pnpm demo:seed`.
    await expectStatus(await admin.request.post(`/api/v1/modules/${MODULE_KEY}/disable`), [200]);
    expect((await moduleOf(admin.request))?.enabled).toBe(false);
    evidence.finalModuleState = `\`${MODULE_KEY}\` disabled for tenant \`demo\`; page \`${MODULE_PAGE}\` and menu \`${MODULE_MENU}\` kept (published), so enabling it again shows them at once without seeding`;
  });
});

// ---------------------------------------------------------------------------------------------
// Evidence files.
// ---------------------------------------------------------------------------------------------

function gitHead(): string {
  try {
    return execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown (not a git checkout)';
  }
}

function cell(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 160);
}

function writeEvidence(): void {
  const date = evidence.startedAt.slice(0, 10);
  const passed = evidence.failures.length === 0;
  const ran = new Set(
    evidence.proposals.map((p) => `${p.view.provider ?? 'none'} / ${p.view.model ?? 'none'}`),
  );
  for (const p of evidence.proposals)
    writeFileSync(resolve(EVIDENCE_DIR, p.file), `${JSON.stringify(p.view, null, 2)}\n`);
  writeFileSync(
    resolve(EVIDENCE_DIR, 'page-history.json'),
    `${JSON.stringify(evidence.history, null, 2)}\n`,
  );
  writeFileSync(
    resolve(EVIDENCE_DIR, 'audit-rows.json'),
    `${JSON.stringify(evidence.audit, null, 2)}\n`,
  );
  const parser = evidence.parser;
  const readme = `# Spec 06 gate evidence

Produced by \`pnpm gate:06\` (\`e2e/gate-06.spec.ts\`) on ${date} at ${evidence.startedAt}.

| | |
| --- | --- |
| Result | ${passed ? 'every step passed' : `FAILED: ${evidence.failures.join('; ')}`} |
| Commit | \`${gitHead()}\` (checkout at run time) |
| AI provider and model | ${[...ran].join(', ') || 'no proposal was stored'} (Playwright started the API with \`AI_PROVIDER=${AI_PROVIDER}\`${LIVE ? ', a live provider: assertions on recorded keys, titles and the refusal were loosened' : '; every answer is a recorded fixture of `packages/ai/fixtures/assistant-demo.json`, matched on the instruction'}) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; tenant \`demo\` from \`pnpm demo:seed\`; Chromium ${VIEWPORT.width}x${VIEWPORT.height} |
| Hosts | demo \`${DEMO_ORIGIN}\`, tenant A \`${TENANT_A_ORIGIN}\` |
| Scenario | docs/specs/06-modules-and-ai-configuration.md, section 2 |
| Module path | ${evidence.firstEnable === null ? 'not reached' : evidence.firstEnable ? 'first enable: the page and menu were seeded as drafts by this run' : 'kept data: the module had been enabled before, so its page and menu were kept rather than seeded'} |
| End state | ${evidence.finalModuleState} |

## Steps

${evidence.steps
  .map(
    (step, index) =>
      `${index + 1}. **${step.title}** ([${step.screenshot}](./${step.screenshot}))\n${step.notes.map((n) => `   - ${n}`).join('\n')}`,
  )
  .join('\n')}

## Proposals

${evidence.proposals
  .map(
    (p) =>
      `- **${p.label}**: [${p.file}](./${p.file}), ${describeProposal(p.view)}; requested by \`${p.view.requestedBy.type}\` \`${p.view.requestedBy.id ?? ''}\`${p.view.reviewedBy ? `, reviewed by \`${p.view.reviewedBy}\` at ${p.view.reviewedAt ?? ''}` : ''}.`,
  )
  .join('\n')}

${parser ? `The approved mapping became version ${parser.approved} of the \`${MAPPING_SOURCE}\` parser (was ${parser.before}); the gate then saved the seeded mapping again as version ${parser.restored}, so the demo keeps its counterparty lookup. Records change only on a run or a replay, and none ran in between on purpose (a scheduled run of the source in that window would have used the approved mapping).` : 'The mapping proposal was not approved.'}

## Page history

[page-history.json](./page-history.json): \`GET /config/pages/${evidence.dashboardKey}/history\`, the assistant's page. The draft version written by the approval has author type \`ai\`, the approver as actor id and the proposal id as \`generationId\`; the published version is the administrator's, from the builder.

| Version | State | Author type | Actor | Proposal | At |
| --- | --- | --- | --- | --- | --- |
${evidence.history.map((v) => `| ${v.version} | ${v.state} | ${v.author.type} | \`${v.author.id ?? ''}\` | \`${v.author.generationId ?? ''}\` | ${v.createdAt} |`).join('\n')}

## Audit rows

[audit-rows.json](./audit-rows.json): every \`modules.*\`, \`ai.*\`, \`config.*\`, \`parsers.*\` and \`semantic.*\` row of tenant \`demo\` written during the run, oldest first, read through \`GET /audit\`.

| At | Actor type | Actor | Action | Target | After |
| --- | --- | --- | --- | --- | --- |
${evidence.audit.map((e) => `| ${e.at} | ${e.actorType} | \`${e.actorId ?? ''}\` | ${e.action} | ${e.targetType} \`${e.targetId ?? ''}\` | \`${cell(e.after)}\` |`).join('\n')}

## Cross-tenant checks (tenant A's administrator)

| Check | Status | Response |
| --- | --- | --- |
${evidence.crossTenant.map((c) => `| ${c.description} | ${c.status} | \`${cell(c.body)}\` |`).join('\n')}

## Decisions a reviewer should know

- The scenario ran on the tenant \`pnpm demo:seed\` builds, as the gate asks. Tenant A (from \`pnpm db:seed\`) stands in for the other tenant: tenant \`acme\` exists only after the Spec 05 gate, and the isolation it would show is the same.
- The demo seed saves a parser on \`${MAPPING_SOURCE}\`, and the source page offers "Suggest a mapping" only for a source without one (T6.6), so the mapping was requested on the Assistant screen (kind mapping, source ${MAPPING_SOURCE}), which sends the same request as that button. The proposal therefore updates the existing parser.
- The module's menu \`${MODULE_MENU}\` was published through \`POST /config/menus/${MODULE_MENU}/publish\` (the page through the builder), as the admin console has no publish button for a module's menu.
- A mapping is suggested from the raw records of the source's latest run; \`${MAPPING_SOURCE}\` was therefore run once just before the request, against the REST stand-in with \`--mutate\` (started by the spec when none answered), so that run has new raw records whatever the scheduler did before.
- The Viewer's variance was read for ${PERIOD.from} to ${PERIOD.to}, set in the filter bar, so the numbers do not depend on the day the gate runs (the page's default is the last 30 days).
- The editor change is a widget title, made in the proposal's JSON editor, the only editor the Approvals screen has.

A person reviews this folder and ticks **Gate 6 passed** in \`PROGRESS.md\`; the test never does.
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'README.md'), readme);
}
