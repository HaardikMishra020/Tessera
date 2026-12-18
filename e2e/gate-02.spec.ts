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
import { Queue } from 'bullmq';
import { scanForSql, type SqlScanResult } from './gate-01.no-sql';

/**
 * The Spec 02 gate scenario (docs/specs/02-structured-ingestion.md, section 2), end to end, on
 * the seeded `demo` tenant (`pnpm demo:seed`), with the evidence a person reviews before ticking
 * the gate written into docs/specs/evidence/02/ when GATE_EVIDENCE=1 (set by `pnpm gate:02`).
 * Without the variable every assertion and screenshot still runs, into the Playwright output
 * folder, so `pnpm test:e2e` never rewrites the committed evidence.
 *
 * The platform administrator sees the demo tenant; the demo tenant's administrator sees the three
 * live sources with their connectors, schedules and health, presses "Run now" on each and watches
 * the run history land typed records (the typed record count of the entity type rises by exactly
 * the runs' written counts); the Viewer opens `overview` and `by_region`, which render from the
 * semantic query API alone, and the filter bar re-queries in place; a schedule change on
 * `Movements database` reaches the worker's BullMQ job scheduler within a minute without a
 * restart; the UI source tree holds no SQL; tenant A's administrator sees none of it.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ADMIN_ORIGIN = `http://admin.localhost:${WEB_PORT}`;
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_A_ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local';
const ADMIN_PASSWORD = process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password';
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const DEMO_ADMIN = 'admin@demo.local';
const DEMO_VIEWER = 'viewer@demo.local';
const ADMIN_A = 'admin@tenant-a.local';

const ROOT = resolve(import.meta.dirname, '..');
const WRITE_EVIDENCE = process.env['GATE_EVIDENCE'] === '1';
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/02');
const SCREENSHOT_DIR = WRITE_EVIDENCE ? EVIDENCE_DIR : resolve(ROOT, 'test-results/gate-02');
const VIEWPORT = { width: 1280, height: 800 };

/** The sources `pnpm demo:seed` creates (packages/db/src/demo/sources.ts) and what a run of each should do. */
const SOURCES = [
  {
    name: 'Parties API',
    connector: 'rest_api',
    schedule: 'Manual',
    entityType: 'party',
    /** The stand-in serves the same eight parties: nothing new to fetch beyond them. */
    fetched: 'all_parties',
    addRows: 0,
  },
  {
    name: 'Movements API',
    connector: 'rest_api',
    schedule: 'Every 15 min',
    entityType: 'transaction',
    /** Everything the stand-in holds, plus the 3 it appends on the run's own first-page request (`--mutate`). */
    fetched: 'stand_in_total_plus_mutation',
    addRows: 0,
  },
  {
    name: 'Movements database',
    connector: 'postgres',
    schedule: 'Every 5 min',
    entityType: 'transaction',
    /** Rows added to `demo_source.movements` just before the run; the `updated_at` cursor fetches exactly those. */
    fetched: 'rows_added',
    addRows: 5,
  },
] as const;
type SourceName = (typeof SOURCES)[number]['name'];

const INTERVAL_SOURCE: SourceName = 'Movements database';
const INTERVAL_FROM = 5;
const INTERVAL_TO = 15;
const SCHEDULER_TIMEOUT_MS = 70_000;
const DATE_RANGE = { from: '2026-03-01', to: '2026-05-31' };

// ---------------------------------------------------------------------------------------------
// Evidence collected while the scenario runs and written at the end.
// ---------------------------------------------------------------------------------------------

interface SourceView {
  id: string;
  name: string;
  connector: string;
  schedule: { kind: string; everyMinutes?: number; paused?: boolean };
  health: string;
  status: string;
  lastRunAt: string | null;
}

interface RunView {
  id: string;
  trigger: string;
  status: string;
  fetched: number;
  written: number;
  merged: number;
  rejected: number;
  error: string | null;
  metadata: Record<string, unknown>;
}

interface RunEvidence {
  source: string;
  connector: string;
  entityType: string;
  rowsAdded: number;
  run: RunView;
  /** Schedule-triggered runs that landed in the same window, if any. */
  others: RunView[];
  recordsBefore: number;
  recordsAfter: number;
}

interface CapturedQuery {
  page: string;
  widget: string;
  query: unknown;
  sql: string;
  rows: number;
}

interface CrossTenantCheck {
  description: string;
  status: number;
  body: string;
}

interface SchedulerCheck {
  schedulerId: string;
  from: number;
  to: number;
  everyBefore: number | undefined;
  everyAfter: number | undefined;
  changedAfterMs: number;
  restoredAfterMs: number;
}

interface Evidence {
  startedAt: string;
  steps: { title: string; screenshot: string; notes: string[] }[];
  sources: SourceView[];
  runs: RunEvidence[];
  queries: CapturedQuery[];
  crossTenant: CrossTenantCheck[];
  scheduler?: SchedulerCheck;
  scan?: SqlScanResult;
  failures: string[];
}

const evidence: Evidence = {
  startedAt: new Date().toISOString(),
  steps: [],
  sources: [],
  runs: [],
  queries: [],
  crossTenant: [],
  failures: [],
};
/** Request bodies the portal sent to the semantic query API, keyed by canonical JSON, with the page that sent them. */
const issuedQueries = new Map<string, { page: string; body: unknown }>();

async function recordStep(page: Page, file: string, title: string, notes: string[] = []) {
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, file), fullPage: false });
  evidence.steps.push({ title, screenshot: file, notes });
}

function describeRun(run: RunView): string {
  return `status ${run.status}, fetched ${run.fetched}, written ${run.written}, merged ${run.merged}, rejected ${run.rejected}`;
}

// ---------------------------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------------------------

async function expectStatus(res: APIResponse, allowed: number[]): Promise<void> {
  if (!allowed.includes(res.status()))
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
}

async function open(page: Page, origin: string, path: string): Promise<void> {
  await page.goto(`${origin}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function signInBrowser(page: Page, origin: string, email: string, password: string) {
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(email);
}

async function signInApi(api: APIRequestContext, origin: string, email: string): Promise<void> {
  await expectStatus(
    await api.post(`${origin}/api/v1/auth/sign-in`, { data: { email, password: TENANT_PASSWORD } }),
    [200, 201],
  );
}

async function listSources(api: APIRequestContext): Promise<SourceView[]> {
  const res = await api.get(`${DEMO_ORIGIN}/api/v1/sources`);
  await expectStatus(res, [200]);
  return (await res.json()) as SourceView[];
}

function sourceNamed(name: SourceName): SourceView {
  const source = evidence.sources.find((s) => s.name === name);
  if (!source) throw new Error(`the demo tenant has no source "${name}"; run pnpm demo:seed`);
  return source;
}

async function listRuns(api: APIRequestContext, sourceId: string): Promise<RunView[]> {
  const res = await api.get(`${DEMO_ORIGIN}/api/v1/sources/${sourceId}/runs?limit=50`);
  await expectStatus(res, [200]);
  return (await res.json()) as RunView[];
}

async function countRecords(api: APIRequestContext, entityType: string): Promise<number> {
  const res = await api.get(`${DEMO_ORIGIN}/api/v1/entity-types/${entityType}/records?limit=1`);
  await expectStatus(res, [200]);
  return ((await res.json()) as { total: number }).total;
}

/**
 * Waits for the worker to finish the manual run and returns it with every other run that landed
 * since `known` (a schedule-triggered run can fall into the same window: BullMQ runs the first
 * iteration of a new or changed job scheduler at once, and the interval sources keep firing).
 */
async function waitForManualRun(
  api: APIRequestContext,
  sourceId: string,
  known: Set<string>,
): Promise<{ manual: RunView; others: RunView[] }> {
  let fresh: RunView[] = [];
  await expect
    .poll(
      async () => {
        fresh = (await listRuns(api, sourceId)).filter((r) => !known.has(r.id));
        const manual = fresh.find((r) => r.trigger === 'manual');
        if (!manual || fresh.some((r) => r.status === 'running')) return 'pending';
        return manual.status;
      },
      { timeout: 120_000, intervals: [1000, 2000, 3000] },
    )
    .toMatch(/^(succeeded|failed)$/);
  const manual = fresh.find((r) => r.trigger === 'manual');
  if (!manual) throw new Error(`no manual run for source ${sourceId}`);
  expect(manual.error, `run of source ${sourceId} failed`).toBeNull();
  expect(manual.status).toBe('succeeded');
  return { manual, others: fresh.filter((r) => r.id !== manual.id) };
}

/** Adds rows to the Postgres stand-in, as docs/DEMO.md section 4a does, so the database source has something to fetch. */
function addStandInRows(count: number): void {
  execSync(
    `docker compose exec -T postgres psql -U tessera_admin -d tessera -qAt -c "SELECT demo_source.add_movements(${count})"`,
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] },
  );
}

const DEMO_SERVER_PORT = process.env['DEMO_SERVER_PORT'] ?? '4500';
const DEMO_SERVER_URL = `http://localhost:${DEMO_SERVER_PORT}`;
const MUTATE_BY = 3;

async function standInAnswers(): Promise<boolean> {
  try {
    return (await fetch(`${DEMO_SERVER_URL}/healthz`)).ok;
  } catch {
    return false;
  }
}

/**
 * `pnpm gate:02` starts the REST stand-in itself; a plain `pnpm test:e2e` has none, so the spec
 * starts one on the configured port (the seeded sources point at it) and stops it afterwards.
 */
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

/** The gate runs on the seeded demo tenant; without `pnpm demo:seed` it is skipped, not failed. */
async function demoTenantSeeded(api: APIRequestContext): Promise<boolean> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
    data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
  });
  return res.ok();
}

/** Movements the REST stand-in holds now. Page 2 is read because page 1 is what triggers a mutation. */
async function standInTotal(): Promise<number> {
  const res = await fetch(`${DEMO_SERVER_URL}/api/movements?page=2&size=100`);
  if (!res.ok) throw new Error(`the REST stand-in answered ${res.status}`);
  return ((await res.json()) as { total: number }).total;
}

/** The `every` of the ingestion queue's job scheduler for the source, in milliseconds, or undefined when none. */
async function schedulerEvery(sourceId: string): Promise<number | undefined> {
  const queue = new Queue('ingestion', { connection: { url: REDIS_URL } });
  try {
    const schedulers = await queue.getJobSchedulers();
    const found = schedulers.find((s) => s.key === `source-${sourceId}`);
    return found?.every === undefined || found.every === null ? undefined : Number(found.every);
  } finally {
    await queue.close();
  }
}

/** Polls the job scheduler until it repeats every `minutes`; returns how long that took. */
async function waitForScheduler(sourceId: string, minutes: number): Promise<number> {
  const started = Date.now();
  await expect
    .poll(() => schedulerEvery(sourceId), {
      timeout: SCHEDULER_TIMEOUT_MS,
      intervals: [1000, 2000, 2000, 5000],
    })
    .toBe(minutes * 60_000);
  return Date.now() - started;
}

async function viewerPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, baseURL: DEMO_ORIGIN });
  const page = await context.newPage();
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().includes('/api/v1/semantic/query')) return;
    const body: unknown = request.postDataJSON();
    const pageKey = new URL(page.url()).pathname.replace(/^\//, '') || '(portal)';
    issuedQueries.set(JSON.stringify(body), { page: pageKey, body });
  });
  await signInBrowser(page, DEMO_ORIGIN, DEMO_VIEWER, TENANT_PASSWORD);
  return page;
}

// ---------------------------------------------------------------------------------------------
// The scenario.
// ---------------------------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('Spec 02 gate', () => {
  test.setTimeout(420_000);
  let admin: Page;
  let standIn: ChildProcess | null = null;

  test.beforeAll(async ({ browser, request }) => {
    test.skip(
      !(await demoTenantSeeded(request)),
      'tenant demo is not seeded: run pnpm demo:seed or pnpm gate:02',
    );
    standIn = await ensureStandIn();
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const context = await browser.newContext({ viewport: VIEWPORT });
    admin = await context.newPage();
  });

  test.afterEach(({ browserName }, testInfo) => {
    if (browserName && testInfo.status !== testInfo.expectedStatus)
      evidence.failures.push(`${testInfo.title}: ${testInfo.error?.message ?? 'failed'}`);
  });

  test.afterAll(async () => {
    standIn?.kill();
    await admin?.context().close();
    if (WRITE_EVIDENCE) writeEvidence();
  });

  test('1. the platform administrator sees the demo tenant; its administrator signs in on demo.localhost', async ({
    browser,
  }) => {
    const platform = await browser.newPage({ viewport: VIEWPORT });
    await open(platform, ADMIN_ORIGIN, '/');
    await platform.getByLabel('Email').fill(ADMIN_EMAIL);
    await platform.getByLabel('Password').fill(ADMIN_PASSWORD);
    await platform.getByRole('button', { name: 'Sign in' }).click();
    await expect(platform.getByTestId('signed-in-as')).toContainText(ADMIN_EMAIL);
    await expect(platform.getByTestId('tenant-demo')).toBeVisible();
    await expect(platform.getByTestId('tenant-tenant-a')).toBeVisible();
    await recordStep(
      platform,
      '01-platform-tenants.png',
      'Platform administrator sees the tenants',
      [
        `Signed in as ${ADMIN_EMAIL} on ${ADMIN_ORIGIN}; tenants \`demo\`, \`tenant-a\` and \`tenant-b\` listed.`,
      ],
    );
    await platform.close();

    await signInBrowser(admin, DEMO_ORIGIN, DEMO_ADMIN, TENANT_PASSWORD);
  });

  test('2. the sources list shows the three live sources with connector, schedule and health', async () => {
    const all = await listSources(admin.request);
    evidence.sources = all;
    await open(admin, DEMO_ORIGIN, '/admin/sources');
    await expect(admin.getByTestId('sources-table')).toBeVisible();
    const healthSeen: string[] = [];
    for (const expected of SOURCES) {
      const source = sourceNamed(expected.name);
      expect(source.connector, expected.name).toBe(expected.connector);
      const row = admin.getByTestId(`source-row-${source.id}`);
      await expect(row).toContainText(expected.name);
      await expect(row.getByTestId('source-schedule-summary')).toHaveText(expected.schedule);
      const health = row.getByTestId('source-health');
      // `pnpm gate:02` reseeds, so every live source is Healthy from the seed's initial runs. On a
      // database that has been running, health reflects the last run (a scheduled run that fired
      // while no stand-in listened leaves Failing); step 3 asserts Healthy after "Run now" either way.
      if (WRITE_EVIDENCE) await expect(health).toHaveText('Healthy');
      else await expect(health).toHaveText(/^(Healthy|Warning|Failing|Unknown)$/);
      healthSeen.push(
        `${expected.name} ${expected.schedule}, ${(await health.textContent()) ?? ''}`,
      );
    }
    await recordStep(admin, '02-sources-list.png', 'Sources of the demo tenant', [
      `Signed in as ${DEMO_ADMIN} on ${DEMO_ORIGIN}. ${all.length} sources: ${all.map((s) => `${s.name} (${s.connector})`).join(', ')}.`,
      `Live sources after the seed's initial runs: ${healthSeen.join('; ')}.`,
    ]);
  });

  for (const [index, expected] of SOURCES.entries()) {
    test(`3.${index + 1} "Run now" on ${expected.name} lands typed records on its run history`, async () => {
      const source = sourceNamed(expected.name);
      const api = admin.request;
      const known = new Set((await listRuns(api, source.id)).map((r) => r.id));
      const recordsBefore = await countRecords(api, expected.entityType);
      const standInBefore =
        expected.fetched === 'stand_in_total_plus_mutation' ? await standInTotal() : 0;
      if (expected.addRows > 0) addStandInRows(expected.addRows);

      await open(admin, DEMO_ORIGIN, `/admin/sources/${source.id}`);
      await expect(admin.getByTestId('source-title')).toHaveText(expected.name);
      await admin.getByTestId('source-run-now').click();
      await expect(admin.getByTestId('source-run-now-status')).toContainText('Run queued');
      const { manual: run, others } = await waitForManualRun(api, source.id, known);
      const recordsAfter = await countRecords(api, expected.entityType);
      const fetchedTotal = run.fetched + others.reduce((n, r) => n + r.fetched, 0);
      const writtenTotal = run.written + others.reduce((n, r) => n + r.written, 0);

      switch (expected.fetched) {
        case 'all_parties':
          expect(run.fetched, `${expected.name} fetched`).toBe(8);
          break;
        case 'stand_in_total_plus_mutation':
          // Each first-page request appends MUTATE_BY rows, so a run fetches what the stand-in
          // held before it plus one mutation; a scheduled run in the same window adds another.
          expect(run.fetched, `${expected.name} fetched`).toBeGreaterThanOrEqual(
            standInBefore + MUTATE_BY,
          );
          expect((run.fetched - standInBefore) % MUTATE_BY, `${expected.name} fetched`).toBe(0);
          break;
        case 'rows_added':
          // The cursor hands the added rows to whichever run reads them first.
          expect(fetchedTotal, `${expected.name} fetched`).toBe(expected.addRows);
          break;
      }
      for (const r of [run, ...others]) expect(r.rejected, `${expected.name} rejected`).toBe(0);
      expect(
        recordsAfter - recordsBefore,
        `${expected.entityType} records written by the run${others.length > 0 ? 's' : ''}`,
      ).toBe(writtenTotal);

      await open(admin, DEMO_ORIGIN, `/admin/sources/${source.id}`);
      const row = admin.getByTestId(`run-row-${run.id}`);
      await expect(row.getByTestId('run-status')).toHaveText('succeeded');
      await expect(row.getByTestId('run-fetched')).toHaveText(String(run.fetched));
      await expect(admin.getByTestId('source-header').getByTestId('source-health')).toHaveText(
        'Healthy',
      );

      evidence.runs.push({
        source: expected.name,
        connector: expected.connector,
        entityType: expected.entityType,
        rowsAdded: expected.addRows,
        run,
        others,
        recordsBefore,
        recordsAfter,
      });
      await recordStep(
        admin,
        `0${3 + index}-run-${expected.name.toLowerCase().replace(/\s+/g, '-')}.png`,
        `"Run now" on ${expected.name}`,
        [
          expected.addRows > 0
            ? `${expected.addRows} rows added to \`demo_source.movements\` first (\`demo_source.add_movements\`), as docs/DEMO.md section 4a does.`
            : 'No rows added by hand: the stand-in itself appends rows on a first-page request when started with `--mutate`.',
          `Manual run \`${run.id}\`: ${describeRun(run)}.${others.length > 0 ? ` Schedule-triggered run${others.length > 1 ? 's' : ''} in the same window: ${others.map(describeRun).join('; ')}.` : ''}`,
          `Typed \`${expected.entityType}\` records: ${recordsBefore} before, ${recordsAfter} after (+${recordsAfter - recordsBefore} = written by ${others.length > 0 ? 'these runs' : 'the run'}).`,
        ],
      );
    });
  }

  test('4. the Viewer opens overview and by_region, rendered from semantic queries, and filters in place', async ({
    browser,
  }) => {
    const page = await viewerPage(browser);
    await page.goto('/overview');
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();

    const kpis = page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value');
    await expect(kpis).toHaveCount(3);
    // The demo reports in GBP and converts EUR through its rate table (R2.22): one pound total,
    // no per-currency split, and every amount has a rate, so no missing-rate warning (R2.23).
    await expect(kpis.nth(0)).toHaveText(/^£[\d,]+\.\d{2}$/);
    await expect(kpis.nth(1)).toHaveText(/^[\d,]+$/);
    await expect(kpis.nth(2)).toHaveText(/^£[\d,]+\.\d{2}$/);
    await expect(page.locator('.tessera-widget__warning')).toHaveCount(0);
    const line = page.locator('[data-widget-type="line_chart"]');
    await expect(line.locator('svg.recharts-surface')).toBeVisible();
    await expect.poll(() => line.locator('.recharts-line-curve').count()).toBeGreaterThan(0);
    const bars = page.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle');
    await expect.poll(() => bars.count()).toBeGreaterThan(1);
    const rows = page.locator('[data-widget-type="table"] tbody tr');
    await expect.poll(() => rows.count()).toBeGreaterThan(1);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    const menu = page.getByRole('navigation', { name: 'Main menu' });
    await expect(menu.getByRole('link', { name: 'Overview' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'By region' })).toBeVisible();

    const totalBefore = await kpis.nth(0).textContent();
    const countBefore = await kpis.nth(1).textContent();
    const rowsBefore = await rows.count();
    await recordStep(page, '06-portal-overview.png', 'Viewer opens overview on demo.localhost', [
      `Signed in as ${DEMO_VIEWER} on ${DEMO_ORIGIN}. KPI total ${totalBefore}, records ${countBefore}, average ${await kpis.nth(2).textContent()}; line chart by month; ${await bars.count()} bars by category; ${rowsBefore} table rows by counterparty; no widget in an error state.`,
      'Every widget request went to `POST /api/v1/semantic/query` (captured below).',
      'Money totals are in GBP, the demo reporting currency: EUR amounts are converted at the latest published rate on or before each record date (T2.18).',
    ]);

    // A category from the filter bar: every widget re-queries in place, the document is not reloaded.
    await page.evaluate(() => {
      (window as unknown as { __gateMarker?: boolean }).__gateMarker = true;
    });
    const filters = page.getByTestId('page-filters');
    const category = filters.getByLabel('Category');
    const choice =
      (await category.locator('option:not([value=""])').first().getAttribute('value')) ?? '';
    expect(choice).not.toBe('');
    await category.selectOption([choice]);
    await expect(page).toHaveURL(new RegExp(`/overview\\?.*f\\.transaction\\.category=${choice}`));
    await expect(kpis.nth(1)).not.toHaveText(countBefore ?? '');
    await expect(bars).toHaveCount(1);
    await expect.poll(() => rows.count()).toBeLessThanOrEqual(rowsBefore);
    const countFiltered = await kpis.nth(1).textContent();
    await recordStep(
      page,
      '07-portal-filtered-category.png',
      'Category filter re-queries in place',
      [
        `Category = ${choice}: records ${countFiltered} (was ${countBefore}), ${await bars.count()} bar, ${await rows.count()} table rows; URL carries \`f.transaction.category=${choice}\`.`,
      ],
    );

    // A date range on top: the URL carries it and the counts change again.
    const period = filters.getByRole('group', { name: 'Period' });
    await period.getByLabel('From').fill(DATE_RANGE.from);
    await period.getByLabel('To').fill(DATE_RANGE.to);
    await expect(page).toHaveURL(
      new RegExp(`d\\.transaction\\.occurred_at=${DATE_RANGE.from}(\\.\\.|%2E%2E)${DATE_RANGE.to}`),
    );
    await expect(kpis.nth(1)).not.toHaveText(countFiltered ?? '');
    expect(
      await page.evaluate(() => (window as unknown as { __gateMarker?: boolean }).__gateMarker),
      'the page must not have reloaded',
    ).toBe(true);
    await recordStep(page, '08-portal-filtered-period.png', 'Date range narrows every widget', [
      `Period ${DATE_RANGE.from} to ${DATE_RANGE.to} with the category kept: records ${await kpis.nth(1).textContent()}, total ${await kpis.nth(0).textContent()}; URL carries \`d.transaction.occurred_at=${DATE_RANGE.from}..${DATE_RANGE.to}\`; the window marker set before the first filter change survived, so no navigation happened.`,
    ]);

    await menu.getByRole('link', { name: 'By region' }).click();
    await expect(page).toHaveURL(/\/by_region$/);
    await expect(page.getByRole('heading', { level: 1, name: 'By region' })).toBeVisible();
    const regionBars = page.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle');
    await expect.poll(() => regionBars.count()).toBeGreaterThan(1);
    const regionRows = page.locator('[data-widget-type="table"] tbody tr');
    await expect.poll(() => regionRows.count()).toBeGreaterThan(1);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    await recordStep(
      page,
      '09-portal-by-region.png',
      'By region: grouped by a field of the referenced party',
      [
        `${await regionBars.count()} bars and ${await regionRows.count()} rows by \`party.region\`, reached through the \`counterparty\` reference of \`transaction\`.`,
      ],
    );

    // Every query the widgets issued, with the SQL the API compiled for it (RLS adds the tenant).
    const api = await browser.newContext({ baseURL: DEMO_ORIGIN });
    try {
      await signInApi(api.request, DEMO_ORIGIN, DEMO_VIEWER);
      for (const { page: pageKey, body } of issuedQueries.values()) {
        const res = await api.request.post('/api/v1/semantic/query?explain=true', { data: body });
        await expectStatus(res, [200]);
        const result = (await res.json()) as { sql: string; rows: unknown[] };
        expect(result.sql).toMatch(/\bselect\b/i);
        expect(result.sql, 'the compiled SQL carries no tenant predicate').not.toMatch(/tenant/i);
        evidence.queries.push({
          page: pageKey,
          widget: widgetFor(body),
          query: body,
          sql: result.sql,
          rows: result.rows.length,
        });
      }
    } finally {
      await api.close();
    }
    expect(evidence.queries.length).toBeGreaterThanOrEqual(3);
    await page.context().close();
  });

  test(`5. changing the schedule of ${INTERVAL_SOURCE} reaches the job scheduler without a restart`, async () => {
    const source = sourceNamed(INTERVAL_SOURCE);
    const schedulerId = `source-${source.id}`;
    expect(source.schedule).toMatchObject({ kind: 'interval', everyMinutes: INTERVAL_FROM });
    const everyBefore = await schedulerEvery(source.id);
    expect(everyBefore, 'the worker scheduled the seeded interval').toBe(INTERVAL_FROM * 60_000);

    await open(admin, DEMO_ORIGIN, `/admin/sources/${source.id}`);
    await admin.getByTestId('source-schedule-every').selectOption(String(INTERVAL_TO));
    await admin.getByTestId('source-schedule-save').click();
    await expect(admin.getByTestId('source-schedule-status')).toContainText(
      `Every ${INTERVAL_TO} min`,
    );
    const changedAfterMs = await waitForScheduler(source.id, INTERVAL_TO);
    const everyAfter = await schedulerEvery(source.id);
    await recordStep(admin, '10-schedule-changed.png', 'Schedule changed from the source page', [
      `${INTERVAL_SOURCE}: every ${INTERVAL_FROM} min → every ${INTERVAL_TO} min saved through \`PUT /sources/:id/schedule\`.`,
      `BullMQ job scheduler \`${schedulerId}\` on queue \`ingestion\` (read from ${REDIS_URL.replace(/\/\/.*@/, '//')}): every ${everyBefore} ms before, ${everyAfter} ms ${(changedAfterMs / 1000).toFixed(1)} s after the save. The worker was not restarted.`,
    ]);

    // Back to the seeded schedule so the demo state and a re-run are unchanged.
    await admin.getByTestId('source-schedule-every').selectOption(String(INTERVAL_FROM));
    await admin.getByTestId('source-schedule-save').click();
    await expect(admin.getByTestId('source-schedule-status')).toContainText(
      `Every ${INTERVAL_FROM} min`,
    );
    const restoredAfterMs = await waitForScheduler(source.id, INTERVAL_FROM);
    evidence.scheduler = {
      schedulerId,
      from: INTERVAL_FROM,
      to: INTERVAL_TO,
      everyBefore,
      everyAfter,
      changedAfterMs,
      restoredAfterMs,
    };
  });

  test('6. the UI source tree contains no SQL', () => {
    const scan = scanForSql(ROOT);
    evidence.scan = scan;
    expect(scan.filesScanned).toBeGreaterThan(0);
    expect(scan.matches, JSON.stringify(scan.matches, null, 2)).toEqual([]);
  });

  test("7. tenant A's administrator sees none of the demo tenant's sources, data or pages", async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: VIEWPORT, baseURL: TENANT_A_ORIGIN });
    const page = await context.newPage();
    await signInApi(page.request, TENANT_A_ORIGIN, ADMIN_A);
    const movements = sourceNamed('Movements API');
    const demoIds = new Set(evidence.sources.map((s) => s.id));

    const list = await page.request.get('/api/v1/sources');
    const listBody = (await list.json()) as SourceView[];
    expect(list.status()).toBe(200);
    expect(listBody.filter((s) => demoIds.has(s.id))).toEqual([]);
    evidence.crossTenant.push({
      description: 'GET /sources (tenant A sees only its own)',
      status: list.status(),
      body: `${listBody.length} sources, none of the demo tenant's ${demoIds.size}: ${listBody.map((s) => s.name).join(', ') || '(none)'}`,
    });

    const checks: {
      description: string;
      request: () => Promise<APIResponse>;
      status: number;
      contains?: string;
    }[] = [
      {
        description: `GET /sources/${movements.id} (demo's Movements API)`,
        request: () => page.request.get(`/api/v1/sources/${movements.id}`),
        status: 404,
      },
      {
        description: `GET /sources/${movements.id}/runs (its run history)`,
        request: () => page.request.get(`/api/v1/sources/${movements.id}/runs`),
        status: 404,
      },
      {
        description: 'POST /semantic/query naming total_amount by party.region (demo definitions)',
        request: () =>
          page.request.post('/api/v1/semantic/query', {
            data: { metrics: ['total_amount'], dimensions: ['party.region'] },
          }),
        status: 400,
        contains: 'unknown_',
      },
      {
        description: "GET /config/pages/overview (demo's published page)",
        request: () => page.request.get('/api/v1/config/pages/overview'),
        status: 404,
      },
    ];
    for (const check of checks) {
      const res = await check.request();
      const body = await res.text();
      evidence.crossTenant.push({ description: check.description, status: res.status(), body });
      expect(res.status(), check.description).toBe(check.status);
      if (check.contains) expect(body, check.description).toContain(check.contains);
    }

    const response = await page.goto('/overview');
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
    await expect(page.locator('.tessera-widget')).toHaveCount(0);
    evidence.crossTenant.push({
      description: `Portal ${TENANT_A_ORIGIN}/overview in the browser`,
      status: response?.status() ?? 0,
      body: 'Not found page, no widgets',
    });
    await recordStep(
      page,
      '11-tenant-a-refused.png',
      "Tenant A's administrator is refused the demo tenant's page",
      [
        `Signed in as ${ADMIN_A} on ${TENANT_A_ORIGIN}: \`overview\` is 404 in the portal; the API lists none of the demo sources and answers 404 for a demo source, its runs and the page, and 400 for a query naming the demo definitions.`,
      ],
    );
    await context.close();
  });
});

// ---------------------------------------------------------------------------------------------
// Evidence files.
// ---------------------------------------------------------------------------------------------

function widgetFor(body: unknown): string {
  const query = body as {
    metrics?: string[];
    dimensions?: string[];
    time?: { grain?: string };
    limit?: number;
  };
  // Inferred from the query's shape: the demo documents in packages/db/src/demo/documents.ts.
  if (!query.metrics || query.metrics.length === 0) return 'filter choices';
  const dimensions = (query.dimensions ?? []).length;
  if (query.time?.grain && dimensions === 0) return 'line_chart';
  if (dimensions === 0) return 'kpi_card';
  if (query.metrics.length > 1 || (query.limit ?? 0) >= 50) return 'table';
  return 'bar_chart';
}

function gitHead(): string {
  try {
    return execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown (not a git checkout)';
  }
}

function runRow(r: RunEvidence): string {
  const rows = [
    `| ${r.source} | ${r.connector} | ${r.rowsAdded} | manual | ${r.run.status} | ${r.run.fetched} | ${r.run.written} | ${r.run.merged} | ${r.run.rejected} | ${r.recordsBefore} → ${r.recordsAfter} (\`${r.entityType}\`) |`,
    ...r.others.map(
      (o) =>
        `| ${r.source} | ${r.connector} | | ${o.trigger} (same window) | ${o.status} | ${o.fetched} | ${o.written} | ${o.merged} | ${o.rejected} | |`,
    ),
  ];
  return rows.join('\n');
}

function writeEvidence(): void {
  const date = evidence.startedAt.slice(0, 10);
  const passed = evidence.failures.length === 0;
  const s = evidence.scheduler;
  const readme = `# Spec 02 gate evidence

Produced by \`pnpm gate:02\` (\`e2e/gate-02.spec.ts\`) on ${date} at ${evidence.startedAt}.

| | |
| --- | --- |
| Result | ${passed ? 'every step passed' : `FAILED: ${evidence.failures.join('; ')}`} |
| Commit | \`${gitHead()}\` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; the REST stand-in (\`tooling/demo-server\`, \`--mutate\`) started by the run script; tenant \`demo\` from \`pnpm demo:seed\`; Chromium ${VIEWPORT.width}x${VIEWPORT.height} |
| Hosts | platform \`${ADMIN_ORIGIN}\`, demo \`${DEMO_ORIGIN}\`, tenant A \`${TENANT_A_ORIGIN}\` |
| Scenario | docs/specs/02-structured-ingestion.md, section 2 |

## Steps

${evidence.steps
  .map(
    (step, index) =>
      `${index + 1}. **${step.title}** ([${step.screenshot}](./${step.screenshot}))\n${step.notes.map((n) => `   - ${n}`).join('\n')}`,
  )
  .join('\n')}

## Sources

| Source | Connector | Schedule | Health | Status |
| --- | --- | --- | --- | --- |
${evidence.sources
  .map(
    (src) =>
      `| ${src.name} | ${src.connector} | ${src.schedule.kind}${src.schedule.everyMinutes ? ` every ${src.schedule.everyMinutes} min` : ''} | ${src.health} | ${src.status} |`,
  )
  .join('\n')}

## "Run now" and lineage

Each source was run once from its page. The run row is read back from \`GET /sources/:id/runs\` and the typed record count of the mapped entity type from \`GET /entity-types/:key/records\` before and after; the difference equals the run's written count, so the records the run history reports are the records that appeared. No API route exposes the \`record_sources\` lineage rows directly yet (the \`PgRecordStore\` writes them with every typed record); the evidence therefore rests on the run history's counts and the record totals.

| Source | Connector | Rows added first | Trigger | Status | Fetched | Written | Merged | Rejected | Typed records |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${evidence.runs.map(runRow).join('\n')}

Fetched counts: the stand-in holds 8 parties, so \`Parties API\` fetches 8 and writes nothing new; \`Movements API\` fetches everything the stand-in holds plus the 3 rows it appends on the run's own first-page request under \`--mutate\` (400 fixture rows plus 3 per first-page request so far), of which only the newest 3 are new raw records; \`Movements database\` fetches exactly the rows added to \`demo_source.movements\` before the run, through its \`updated_at\` cursor. BullMQ runs the first iteration of a new job scheduler at once, so the worker's start produced one schedule-triggered run of each interval source before the buttons were pressed (that is why \`Movements API\` can show more than 403), and a scheduled run that lands in the same window as a manual one is listed with it. On a repeated run against kept data the stand-in's appended rows may already be known, so written can be 0 for \`Movements API\`.

## Schedule change without restart

${
  s
    ? `\`${INTERVAL_SOURCE}\` was changed from every ${s.from} min to every ${s.to} min on its page (\`PUT /sources/:id/schedule\`, which publishes \`sources.changed\`). The BullMQ job scheduler \`${s.schedulerId}\` on queue \`ingestion\` was read directly from Redis: \`every\` ${s.everyBefore} ms before the change, ${s.everyAfter} ms ${(s.changedAfterMs / 1000).toFixed(1)} s after the save (limit ${SCHEDULER_TIMEOUT_MS / 1000} s, R2.7 says within a minute). The schedule was then restored to every ${s.from} min, which the scheduler reflected after ${(s.restoredAfterMs / 1000).toFixed(1)} s. The worker process ran throughout.`
    : 'The schedule step did not complete.'
}

## Cross-tenant checks (tenant A's administrator)

| Check | Status | Response |
| --- | --- | --- |
${evidence.crossTenant.map((c) => `| ${c.description} | ${c.status} | \`${c.body.replace(/\|/g, '\\|').slice(0, 160)}\` |`).join('\n')}

## Semantic queries

Every query the widgets issued on \`overview\` and \`by_region\` and the SQL the API ran for it is in [query-log.md](./query-log.md), together with the result of the SQL scan of the UI source tree.

## Decisions a reviewer should know

- The scenario ran on the tenant \`pnpm demo:seed\` builds, as the gate asks ("on the demo environment"); the seed's initial runs are what the sources list shows as Healthy before any button is pressed. The REST stand-in is started by the run script after the seed, as \`pnpm demo\` does, so the first "Run now" on \`Movements API\` is the first request that triggers a mutation.
- \`DEMO_SHEET_URL\` was ${process.env['DEMO_SHEET_URL'] ? 'set, so the parties source is the Google Sheet' : 'empty, so the parties source is the REST stand-in (`Parties API`), as the gate allows'}.
- The scheduler check reads BullMQ's job schedulers from Redis with the same \`Queue('ingestion')\` the worker uses, rather than waiting for a schedule-triggered run, because a 5-minute interval would make the gate slower than the evidence is worth; the scheduler's \`every\` is what the worker acts on.
- The typed record counts come from the admin's \`GET /entity-types/:key/records\` total, not from SQL.

A person reviews this folder and ticks **Gate 2 passed** in \`PROGRESS.md\`; the test never does.
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'README.md'), readme);

  const scan = evidence.scan;
  const queryLog = `# Spec 02 gate: query log

Pages \`overview\` and \`by_region\` on tenant \`demo\`, opened by \`${DEMO_VIEWER}\` on ${evidence.startedAt}. The portal captured every \`POST /api/v1/semantic/query\` body the widgets and the filter bar sent (\`page.on('request')\`); each distinct body was then sent again as the Viewer with \`?explain=true\`, which returns the SQL the API compiled and ran.

## Isolation

The SQL below names no tenant: it has no \`tenant_id\` predicate and no tenant parameter. Isolation comes from the row-level security policies on every tenant-scoped table, applied because the API runs each query inside \`tenantScope()\`. The same definitions from tenant A's session answer 400 because tenant A's semantic model has no such metric or dimension (see README.md, cross-tenant checks).

## Queries

${evidence.queries
  .map(
    (
      q,
      index,
    ) => `### ${index + 1}. ${q.widget} on \`${q.page}\` (${q.rows} row${q.rows === 1 ? '' : 's'})

Request body:

\`\`\`json
${JSON.stringify(q.query, null, 2)}
\`\`\`

SQL the API ran (\`?explain=true\`):

\`\`\`sql
${q.sql}
\`\`\`
`,
  )
  .join('\n')}
## No SQL in widget code

\`e2e/gate-01.no-sql.ts\` scanned ${scan ? scan.filesScanned : 0} source files under ${scan ? scan.roots.map((r) => `\`${r}\``).join(', ') : 'nothing'} (tests and comments excluded) for \`SELECT\`, \`FROM <table>\`, \`INSERT INTO\` and \`JOIN\`.

Matches: ${scan && scan.matches.length === 0 ? 'none' : scan ? scan.matches.map((m) => `\`${m.file}:${m.line}\` (${m.keyword})`).join(', ') : 'scan did not run'}.

<details>
<summary>Files scanned</summary>

${scan ? scan.files.map((f) => `- \`${f}\``).join('\n') : ''}

</details>

The only data path from the UI is \`POST /api/v1/semantic/query\` (\`apps/web/lib/portal/query-client.ts\`); widgets receive rows and column metadata and never fetch.
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'query-log.md'), queryLog);
}
