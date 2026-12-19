import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from '@playwright/test';

/**
 * The Spec 05 gate scenario (docs/specs/05-admin-onboarding.md, section 2), end to end, with the
 * evidence a person reviews before ticking the gate written into docs/specs/evidence/05/ when
 * GATE_EVIDENCE=1 (set by `pnpm gate:05`). Without the variable every assertion and screenshot
 * still runs, into the Playwright output folder, so `pnpm test:e2e` never rewrites the evidence.
 *
 * Signed in as the platform administrator, using only the console: create tenant `acme` from the
 * platform console and open its onboarding (1 of 8); create the `party` entity type from its
 * archetype; upload a CSV and add a REST source on the stand-in; map both; run them; define a
 * metric and build, publish and menu a page in the builder; mark the modules step not needed and
 * enable a customer module; create a role `Analyst` with `pages.view` and `semantic.query` on the
 * Roles screen and a user holding it. Each step turns done by itself, read back from the checklist
 * after every action, until 8 of 8. The user opens the portal URL from the last step, signs in on
 * the tenant's host, sees the published page and is refused every admin screen the role does not
 * open. Tenant `demo` sees nothing of the new tenant.
 *
 * Re-runnable: the slug is `acme` when no tenant holds it (a fresh environment) and `acme-<suffix>`
 * otherwise, so every run onboards a tenant of its own.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ADMIN_ORIGIN = `http://admin.localhost:${WEB_PORT}`;
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local';
const ADMIN_PASSWORD = process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password';
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';
const DEMO_SERVER_PORT = process.env['DEMO_SERVER_PORT'] ?? '4500';
const DEMO_SERVER_URL = `http://localhost:${DEMO_SERVER_PORT}`;

const ROOT = resolve(import.meta.dirname, '..');
const WRITE_EVIDENCE = process.env['GATE_EVIDENCE'] === '1';
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/05');
const SCREENSHOT_DIR = WRITE_EVIDENCE ? EVIDENCE_DIR : resolve(ROOT, 'test-results/gate-05');
const VIEWPORT = { width: 1440, height: 900 };
const CSV_FIXTURE = resolve(ROOT, 'fixtures/parties.csv');

const suffix = Date.now().toString(36);
const TENANT_NAME = 'Acme';
const ENTITY_TYPE = 'party';
const REST_SOURCE_NAME = 'Parties API';
const METRIC_KEY = 'party_count';
const PAGE_KEY = 'onboarding_overview';
const PAGE_TITLE = 'Parties overview';
const ROLE_NAME = 'Analyst';
const ROLE_PERMISSIONS = ['pages.view', 'semantic.query'];

const STEP_KEYS = [
  'tenant',
  'sources',
  'mappings',
  'ingestion',
  'dashboards',
  'modules',
  'users',
  'access',
] as const;
type StepKey = (typeof STEP_KEYS)[number];
type StepStatus = 'todo' | 'done' | 'not_needed';

/** The mapping of `fixtures/parties.csv` (header `Identifier,Name,Type,Region`) onto the archetype. */
const CSV_MAPPING = {
  kind: 'mapping',
  entityType: ENTITY_TYPE,
  skipRows: 0,
  columns: [
    { source: 'Identifier', target: 'identifier', transforms: [{ op: 'trim' }] },
    { source: 'Name', target: 'name', transforms: [{ op: 'trim' }] },
    { source: 'Type', target: 'party_type', transforms: [{ op: 'trim' }, { op: 'lower' }] },
  ],
  locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London', currency: 'GBP' },
};

/** The mapping of the stand-in's `GET /api/parties` records (`identifier`, `name`, `region`). */
const REST_MAPPING = {
  kind: 'mapping',
  entityType: ENTITY_TYPE,
  skipRows: 0,
  columns: [
    { source: 'identifier', target: 'identifier', transforms: [{ op: 'trim' }] },
    { source: 'name', target: 'name', transforms: [{ op: 'trim' }] },
  ],
  locale: { decimal: '.', dateFormat: 'yyyy-MM-dd', timezone: 'UTC', currency: 'GBP' },
};

const METRIC = {
  key: METRIC_KEY,
  name: 'Parties',
  entityType: ENTITY_TYPE,
  aggregation: 'count',
  format: { kind: 'number', decimals: 0 },
};

// ---------------------------------------------------------------------------------------------
// API shapes read by the gate.
// ---------------------------------------------------------------------------------------------

interface OnboardingStepView {
  key: StepKey;
  position: number;
  title: string;
  status: StepStatus;
  detail: string;
  evidence: Record<string, number>;
  href: string;
  surface: 'admin' | 'portal';
  notNeeded: { actorType: string; actorId: string | null; at: string } | null;
}

interface OnboardingView {
  tenant: { slug: string; name: string; status: string } | null;
  steps: OnboardingStepView[];
  completed: number;
  total: number;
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
}

interface ModuleView {
  key: string;
  name: string;
  platform: boolean;
  enabled: boolean;
}

interface RoleView {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
}

interface UserView {
  id: string;
  email: string;
  roles: { id: string; name: string }[];
}

interface AuditEntry {
  id: string | number;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: unknown;
  after: unknown;
  at: string;
}

// ---------------------------------------------------------------------------------------------
// Evidence collected while the scenario runs and written at the end.
// ---------------------------------------------------------------------------------------------

interface Checkpoint {
  action: string;
  completed: number;
  total: number;
  statuses: Record<StepKey, StepStatus>;
  details: Record<StepKey, string>;
  screenshot: string | null;
}

interface Check {
  description: string;
  expected: string;
  actual: string;
}

interface Evidence {
  startedAt: string;
  slug: string;
  tenantOrigin: string;
  steps: { title: string; screenshot: string; notes: string[] }[];
  checkpoints: Checkpoint[];
  runs: { source: string; run: RunView }[];
  records: number;
  module: { key: string; name: string } | null;
  roleId: string | null;
  audit: AuditEntry[];
  analyst: Check[];
  isolation: Check[];
  failures: string[];
}

const evidence: Evidence = {
  startedAt: new Date().toISOString(),
  slug: '',
  tenantOrigin: '',
  steps: [],
  checkpoints: [],
  runs: [],
  records: 0,
  module: null,
  roleId: null,
  audit: [],
  analyst: [],
  isolation: [],
  failures: [],
};

async function recordStep(page: Page, file: string, title: string, notes: string[] = []) {
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, file), fullPage: true });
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

/** Navigate and wait for React to hydrate, so typing never races a controlled input. */
async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

function describeRun(run: RunView): string {
  return `${run.trigger} run: status ${run.status}, fetched ${run.fetched}, written ${run.written}, merged ${run.merged}, rejected ${run.rejected}`;
}

/** `pnpm gate:05` starts the REST stand-in; under plain `pnpm test:e2e` the spec starts one itself. */
async function standInAnswers(): Promise<boolean> {
  try {
    return (await fetch(`${DEMO_SERVER_URL}/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

async function ensureStandIn(): Promise<ChildProcess | null> {
  if (await standInAnswers()) return null;
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve(ROOT, 'tooling/demo-server/src/main.ts')],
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

/** Identifiers of the CSV fixture and of the stand-in's parties: their union is the typed record count. */
async function expectedPartyCount(): Promise<number> {
  const csv = readFileSync(CSV_FIXTURE, 'utf8').trim().split(/\r?\n/).slice(1);
  const ids = new Set(csv.map((line) => (line.split(',')[0] ?? '').trim()));
  const res = await fetch(`${DEMO_SERVER_URL}/api/parties`);
  if (!res.ok) throw new Error(`the REST stand-in answered ${res.status}`);
  for (const party of (await res.json()) as { identifier: string }[])
    ids.add(party.identifier.trim());
  return ids.size;
}

// ---------------------------------------------------------------------------------------------
// The scenario.
// ---------------------------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('Spec 05 gate', () => {
  test.setTimeout(240_000);
  let admin: Page;
  let standIn: ChildProcess | null = null;
  let slug = '';
  let tenantOrigin = '';
  let analystEmail = '';
  const analystPassword = `analyst-${suffix}-password`;
  let restSourceId = '';
  let restFirstRunId = '';
  let expectedRecords = 0;

  async function onboarding(): Promise<OnboardingView> {
    return getJson<OnboardingView>(admin.request, `${ADMIN_ORIGIN}/api/v1/onboarding`);
  }

  function statusOf(view: OnboardingView, key: StepKey): StepStatus {
    const step = view.steps.find((s) => s.key === key);
    if (!step) throw new Error(`the checklist has no step ${key}`);
    return step.status;
  }

  /**
   * Waits until the checklist shows `expected` for the named steps (state written by the worker
   * lands a little after the screen action), then checks the Onboarding page shows the same
   * statuses and progress, that progress never fell, and records the checkpoint.
   */
  async function checkpoint(
    action: string,
    expected: Partial<Record<StepKey, StepStatus>>,
    screenshot: string | null,
  ): Promise<OnboardingView> {
    await expect
      .poll(
        async () => {
          const view = await onboarding();
          return Object.fromEntries(
            Object.keys(expected).map((k) => [k, statusOf(view, k as StepKey)]),
          );
        },
        { timeout: 90_000, intervals: [500, 1000, 2000] },
      )
      .toEqual(expected);
    const view = await onboarding();
    const previous = evidence.checkpoints.at(-1);
    if (previous)
      expect(view.completed, `progress after "${action}"`).toBeGreaterThanOrEqual(
        previous.completed,
      );

    await open(admin, `${ADMIN_ORIGIN}/admin/onboarding`);
    await expect(admin.getByTestId('onboarding-progress')).toContainText(
      `${view.completed} of ${view.total} steps complete`,
    );
    for (const step of view.steps)
      await expect(admin.getByTestId(`onboarding-step-${step.key}`)).toHaveAttribute(
        'data-status',
        step.status,
      );
    if (screenshot) await admin.screenshot({ path: resolve(SCREENSHOT_DIR, screenshot) });

    const statuses = {} as Record<StepKey, StepStatus>;
    const details = {} as Record<StepKey, string>;
    for (const step of view.steps) {
      statuses[step.key] = step.status;
      details[step.key] = step.detail;
    }
    evidence.checkpoints.push({
      action,
      completed: view.completed,
      total: view.total,
      statuses,
      details,
      screenshot,
    });
    return view;
  }

  async function sourceRuns(sourceId: string): Promise<RunView[]> {
    return getJson<RunView[]>(
      admin.request,
      `${ADMIN_ORIGIN}/api/v1/sources/${sourceId}/runs?limit=50`,
    );
  }

  async function uploadRuns(): Promise<RunView[]> {
    return getJson<RunView[]>(
      admin.request,
      `${ADMIN_ORIGIN}/api/v1/entity-types/${ENTITY_TYPE}/uploads?limit=50`,
    );
  }

  /** Waits for a run of the given trigger, not among `known`, to finish, and returns it. */
  async function waitForRun(
    list: () => Promise<RunView[]>,
    trigger: string,
    known: ReadonlySet<string>,
  ): Promise<RunView> {
    let found: RunView | undefined;
    await expect
      .poll(
        async () => {
          found = (await list()).find((r) => r.trigger === trigger && !known.has(r.id));
          return found?.status ?? 'pending';
        },
        { timeout: 120_000, intervals: [1000, 2000, 3000] },
      )
      .toMatch(/^(succeeded|failed)$/);
    if (!found) throw new Error(`no ${trigger} run appeared`);
    expect(found.error, describeRun(found)).toBeNull();
    expect(found.status).toBe('succeeded');
    return found;
  }

  test.beforeAll(async ({ browser }) => {
    standIn = await ensureStandIn();
    expectedRecords = await expectedPartyCount();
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

  test('1. the platform administrator creates the tenant and opens its onboarding: 1 of 8', async () => {
    await open(admin, `${ADMIN_ORIGIN}/`);
    await admin.getByLabel('Email').fill(ADMIN_EMAIL);
    await admin.getByLabel('Password').fill(ADMIN_PASSWORD);
    await admin.getByRole('button', { name: 'Sign in' }).click();
    await expect(admin.getByTestId('signed-in-as')).toContainText(ADMIN_EMAIL);
    await expect(admin.getByTestId('tenant-list')).toBeVisible();

    const tenants = await getJson<{ slug: string }[]>(
      admin.request,
      `${ADMIN_ORIGIN}/api/v1/platform/tenants`,
    );
    slug = tenants.some((t) => t.slug === 'acme') ? `acme-${suffix}` : 'acme';
    tenantOrigin = `http://${slug}.localhost:${WEB_PORT}`;
    analystEmail = `analyst@${slug}.local`;
    evidence.slug = slug;
    evidence.tenantOrigin = tenantOrigin;

    const form = admin.getByTestId('create-tenant-form');
    await form.getByLabel(/^Slug/).fill(slug);
    await form.getByLabel('Name', { exact: true }).fill(TENANT_NAME);
    await form.getByLabel('First administrator email').fill(`admin@${slug}.local`);
    await form.getByLabel(/First administrator password/).fill(`acme-${suffix}-password`);
    await form.getByRole('button', { name: 'Create tenant' }).click();
    await expect(admin.getByTestId('create-tenant-status')).toContainText(`(${slug})`);
    await recordStep(admin, '01-tenant-created.png', `Tenant \`${slug}\` created`, [
      `Signed in as the platform administrator on ${ADMIN_ORIGIN}; the tenant was created from the platform console's "Create a tenant" form with its first administrator.`,
    ]);

    await admin.getByTestId('create-tenant-onboarding').click();
    await expect(admin).toHaveURL(/\/admin\/onboarding$/);
    await expect(admin.getByTestId('acting-tenant')).toContainText(`(${slug})`);
    await expect(admin.getByTestId('onboarding-steps').locator('tbody tr')).toHaveCount(8);
    await expect(admin.getByTestId('onboarding-portal-url')).toHaveAttribute(
      'href',
      `${tenantOrigin}/`,
    );

    const view = await checkpoint(
      'Tenant created; onboarding opened',
      {
        tenant: 'done',
        sources: 'todo',
        mappings: 'todo',
        ingestion: 'todo',
        dashboards: 'todo',
        modules: 'todo',
        users: 'todo',
        access: 'todo',
      },
      '02-onboarding-start.png',
    );
    expect(view.completed).toBe(1);
    expect(view.total).toBe(8);
    expect(view.tenant?.slug).toBe(slug);
  });

  test('2. an entity type from the party archetype', async () => {
    await open(admin, `${ADMIN_ORIGIN}/admin/entity-types/new`);
    await admin.getByTestId('entity-type-archetype').selectOption(ENTITY_TYPE);
    await expect(admin.getByTestId('entity-type-key')).toHaveValue(ENTITY_TYPE);
    await admin.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(admin).toHaveURL(new RegExp(`/admin/entity-types/${ENTITY_TYPE}$`));
    await admin.getByTestId('entity-type-editor-tab-json').click();
    await expect(admin.getByTestId('entity-type-editor-text')).toHaveValue(/"identifier"/);
    await recordStep(admin, '03-entity-type.png', 'Entity type `party` from its archetype', [
      'Entity types → New → start from archetype `party` → Create: name, type, identifier (natural key), email, phone, address.',
    ]);
    await checkpoint('Entity type created', { tenant: 'done', sources: 'todo' }, null);
  });

  test('3. a CSV upload brings in raw records: sources done', async () => {
    await open(admin, `${ADMIN_ORIGIN}/admin/uploads/${ENTITY_TYPE}`);
    await admin.getByLabel('CSV or XLSX file').setInputFiles(CSV_FIXTURE);
    await admin.getByRole('button', { name: 'Upload' }).click();
    await expect(admin.getByTestId('upload-status')).toContainText('Uploaded');
    await expect(admin.getByTestId('upload-run').first()).toBeVisible();
    const status = (await admin.getByTestId('upload-status').textContent()) ?? '';
    await recordStep(admin, '04-csv-upload.png', 'CSV upload `fixtures/parties.csv`', [
      `Uploads → Party → file \`parties.csv\`: ${status.trim()}`,
      'No mapping exists yet, so the rows are stored as raw records and wait for one.',
    ]);
    await checkpoint(
      'CSV uploaded',
      { sources: 'done', mappings: 'todo', ingestion: 'todo' },
      '05-onboarding-after-upload.png',
    );
  });

  test('4. a REST source on the stand-in, tested, saved and run', async () => {
    await open(admin, `${ADMIN_ORIGIN}/admin/sources/new`);
    await admin.getByTestId('connector-card-rest_api').click();
    await expect(admin.getByTestId('source-config-form')).toBeVisible();
    await admin.getByTestId('source-name').fill(REST_SOURCE_NAME);
    await admin.getByTestId('source-field-url').fill(`${DEMO_SERVER_URL}/api/parties`);
    await admin.getByTestId('source-field-idField').fill('identifier');
    await admin.getByTestId('source-test').click();
    const result = admin.getByTestId('source-test-result');
    await expect(result).toContainText('HTTP 200');
    await expect(result).toHaveAttribute('data-ok', 'true');
    await recordStep(admin, '06-rest-source-test.png', 'REST source: connection tested', [
      `Sources → New source → REST API, URL \`${DEMO_SERVER_URL}/api/parties\` (the REST stand-in, \`tooling/demo-server\`), id field \`identifier\`: ${((await result.textContent()) ?? '').trim()}`,
    ]);
    await admin.getByTestId('source-next').click();
    await expect(admin.getByTestId('source-save')).toBeVisible();
    await admin.getByTestId('source-save').click();
    await expect(admin).toHaveURL(/\/admin\/sources\/[0-9a-f-]{36}$/);
    restSourceId = admin.url().split('/').pop() ?? '';
    await expect(admin.getByTestId('hydrated')).toBeAttached();
    await expect(admin.getByTestId('source-title')).toHaveText(REST_SOURCE_NAME);

    await admin.getByTestId('source-run-now').click();
    await expect(admin.getByTestId('source-run-now-status')).toContainText('Run queued');
    const run = await waitForRun(() => sourceRuns(restSourceId), 'manual', new Set());
    restFirstRunId = run.id;
    expect(run.fetched).toBeGreaterThan(0);
    expect(run.written, 'no mapping yet, so nothing is typed').toBe(0);
    evidence.runs.push({ source: REST_SOURCE_NAME, run });
    await open(admin, `${ADMIN_ORIGIN}/admin/sources/${restSourceId}`);
    await expect(admin.getByTestId(`run-row-${run.id}`)).toContainText('awaiting a mapping');
    await recordStep(admin, '07-rest-source-run.png', 'REST source: "Run now" before a mapping', [
      `${describeRun(run)}; the run history marks it as awaiting a mapping.`,
    ]);
    await checkpoint('REST source created and run', { sources: 'done', mappings: 'todo' }, null);
  });

  test('5. both sources mapped onto party: mappings done', async () => {
    // The upload's mapping, from the upload page.
    await open(admin, `${ADMIN_ORIGIN}/admin/uploads/${ENTITY_TYPE}`);
    await admin.getByTestId('mapping-view-json').click();
    await admin.getByTestId('mapping-text').fill(JSON.stringify(CSV_MAPPING, null, 2));
    await admin.getByTestId('mapping-preview').click();
    await expect(admin.getByTestId('mapping-preview-summary')).toContainText('rows previewed');
    await admin.getByTestId('mapping-save').click();
    await expect(admin.getByTestId('mapping-status')).toContainText('Saved mapping version 1');
    await recordStep(admin, '08-csv-mapping.png', 'CSV mapping saved', [
      'Columns `Identifier`, `Name`, `Type` → fields `identifier`, `name`, `party_type`, previewed then saved (version 1).',
    ]);
    await checkpoint('CSV mapped (the REST source still is not)', { mappings: 'todo' }, null);

    // The REST source's mapping, from its page; the section loads the sample columns first.
    await open(admin, `${ADMIN_ORIGIN}/admin/sources/${restSourceId}`);
    await admin.getByTestId('source-mapping-entity-type').selectOption(ENTITY_TYPE);
    await expect(
      admin
        .getByTestId('mapping-source-identifier')
        .locator('option', { hasText: 'identifier' })
        .first(),
    ).toBeAttached();
    await admin.getByTestId('mapping-view-json').click();
    await admin.getByTestId('mapping-text').fill(JSON.stringify(REST_MAPPING, null, 2));
    await admin.getByTestId('mapping-preview').click();
    await expect(admin.getByTestId('mapping-preview-summary')).toContainText('rows previewed');
    await admin.getByTestId('mapping-save').click();
    await expect(admin.getByTestId('mapping-status')).toContainText('Saved mapping version 1');
    await recordStep(admin, '09-rest-mapping.png', 'REST mapping saved', [
      'Record fields `identifier`, `name` → fields `identifier`, `name`, previewed over the run then saved (version 1).',
    ]);
    await checkpoint(
      'Both sources mapped',
      { sources: 'done', mappings: 'done', ingestion: 'todo' },
      '10-onboarding-after-mappings.png',
    );
  });

  test('6. both sources run with their mappings and write records: ingestion done', async () => {
    const knownUploads = new Set((await uploadRuns()).map((r) => r.id));
    await open(admin, `${ADMIN_ORIGIN}/admin/uploads/${ENTITY_TYPE}`);
    await admin.getByTestId('replay-run').first().click();
    await expect(admin.getByTestId('replay-run-status').first()).toContainText('Replay queued');
    const csvRun = await waitForRun(uploadRuns, 'replay', knownUploads);
    evidence.runs.push({ source: 'Upload: parties.csv', run: csvRun });

    const knownRest = new Set((await sourceRuns(restSourceId)).map((r) => r.id));
    await open(admin, `${ADMIN_ORIGIN}/admin/sources/${restSourceId}`);
    await admin.getByTestId(`run-replay-${restFirstRunId}`).click();
    await expect(admin.getByTestId('run-replay-status')).toContainText('Replay queued');
    const restRun = await waitForRun(() => sourceRuns(restSourceId), 'replay', knownRest);
    evidence.runs.push({ source: REST_SOURCE_NAME, run: restRun });

    for (const run of [csvRun, restRun]) expect(run.rejected, describeRun(run)).toBe(0);
    expect(csvRun.written + restRun.written, 'typed records created by the two runs').toBe(
      expectedRecords,
    );
    const records = await getJson<{ total: number }>(
      admin.request,
      `${ADMIN_ORIGIN}/api/v1/entity-types/${ENTITY_TYPE}/records?limit=1`,
    );
    expect(records.total).toBe(expectedRecords);
    evidence.records = records.total;

    await open(admin, `${ADMIN_ORIGIN}/admin/sources/${restSourceId}`);
    await expect(admin.getByTestId(`run-row-${restRun.id}`).getByTestId('run-written')).toHaveText(
      String(restRun.written),
    );
    await recordStep(admin, '11-runs-written.png', 'Both sources run with their mappings', [
      `Upload: Replay on the upload run → ${describeRun(csvRun)}.`,
      `${REST_SOURCE_NAME}: Replay on the first run → ${describeRun(restRun)}.`,
      `Typed \`${ENTITY_TYPE}\` records: ${records.total}, the union of the CSV's and the stand-in's identifiers (the natural key merges the parties both sources hold).`,
    ]);
    await checkpoint(
      'Both sources run with their mappings',
      { mappings: 'done', ingestion: 'done', dashboards: 'todo' },
      '12-onboarding-after-runs.png',
    );
  });

  test('7. a page built in the builder, published and added to the menu: dashboards and access done', async () => {
    // A metric for the page to show, from the Semantic screen.
    await open(admin, `${ADMIN_ORIGIN}/admin/semantic/metrics/new`);
    await admin.getByTestId('definition-editor-tab-json').click();
    await admin.getByTestId('definition-editor-text').fill(JSON.stringify(METRIC, null, 2));
    await admin.getByRole('button', { name: 'Create' }).click();
    await expect(admin).toHaveURL(new RegExp(`/admin/semantic/metrics/${METRIC_KEY}$`));

    await open(admin, `${ADMIN_ORIGIN}/admin/pages/new/build`);
    await admin.getByTestId('builder-new-key').fill(PAGE_KEY);
    await admin.getByTestId('builder-new-title').fill(PAGE_TITLE);
    await admin.getByTestId('builder-new-start').click();
    await expect(admin.getByTestId('builder-canvas')).toBeVisible();
    await admin.getByTestId('builder-palette-kpi_card').click();
    await expect(admin.getByTestId('builder-widget-0')).toHaveAttribute('data-selected', 'true');
    await admin.getByTestId('builder-query-metric').selectOption(METRIC_KEY);
    await admin.getByTestId('builder-widget-title').fill('Parties');
    await admin.getByTestId('builder-widget-title').press('Enter');
    await expect(admin.getByTestId('builder-widget-0').locator('.tessera-kpi__value')).toHaveText(
      String(expectedRecords),
    );

    await admin.getByTestId('builder-save').click();
    await expect(admin.getByTestId('builder-notice')).toHaveText('Saved draft version 1.');
    await admin.getByTestId('builder-publish').click();
    await expect(admin.getByTestId('builder-notice')).toContainText('Published version');
    await admin.getByTestId('builder-menu-open').click();
    await expect(admin.getByTestId('builder-menu-dialog')).toBeVisible();
    await expect(admin.getByTestId('builder-menu-label')).toHaveValue(PAGE_TITLE);
    await admin.getByTestId('builder-menu-confirm').click();
    await expect(admin.getByTestId('builder-notice')).toHaveText(
      'Added to the menu and published the menu.',
    );
    await recordStep(admin, '13-page-builder.png', `Page \`${PAGE_KEY}\` built and published`, [
      `Semantic → metric \`${METRIC_KEY}\` (count of \`${ENTITY_TYPE}\`), then Pages → builder: a KPI card on that metric showing ${expectedRecords} in the live preview; saved, published, and added to menu \`main\`, which the builder publishes.`,
    ]);
    await checkpoint(
      'Page built, published and added to the menu',
      { dashboards: 'done', access: 'done', modules: 'todo', users: 'todo' },
      '14-onboarding-after-page.png',
    );
  });

  test('8. the modules step: marked not needed, then a customer module enabled', async () => {
    await open(admin, `${ADMIN_ORIGIN}/admin/onboarding`);
    await admin.getByTestId('onboarding-not-needed-modules').click();
    await expect(admin.getByTestId('onboarding-step-modules')).toHaveAttribute(
      'data-status',
      'not_needed',
    );
    await checkpoint('Modules step marked not needed', { modules: 'not_needed' }, null);
    await open(admin, `${ADMIN_ORIGIN}/admin/onboarding`);
    await recordStep(admin, '15-modules-not-needed.png', 'Step 6 marked not needed', [
      'The administrator marked the modules step not needed on the Onboarding page; the mark records who and when (audit `onboarding.mark_not_needed`).',
    ]);

    const modules = await getJson<ModuleView[]>(admin.request, `${ADMIN_ORIGIN}/api/v1/modules`);
    const customer = modules.find((m) => !m.platform);
    if (!customer) {
      evidence.steps.push({
        title: 'No customer module loaded',
        screenshot: '15-modules-not-needed.png',
        notes: [
          'TESSERA_MODULES lists no customer module, so step 6 stays "not needed" (Spec 05 open question, default adopted 2026-12-18).',
        ],
      });
      return;
    }
    evidence.module = { key: customer.key, name: customer.name };
    await open(admin, `${ADMIN_ORIGIN}/admin/modules`);
    await expect(admin.getByTestId(`module-${customer.key}-state`)).toHaveText('Disabled');
    await admin.getByTestId(`module-${customer.key}-enable`).click();
    await expect(admin.getByTestId(`module-${customer.key}-status`)).toContainText('is enabled');
    await expect(admin.getByTestId(`module-${customer.key}-state`)).toHaveText('Enabled');
    await recordStep(admin, '16-module-enabled.png', `Module \`${customer.key}\` enabled`, [
      `Modules → ${customer.name} → Enable: its pages and menus are seeded as drafts for review (audit \`modules.enable\`).`,
    ]);
    await checkpoint('Customer module enabled', { modules: 'done' }, null);
  });

  test('9. a custom role Analyst on the Roles screen and a user holding it: 8 of 8', async () => {
    await open(admin, `${ADMIN_ORIGIN}/admin/roles`);
    await expect(admin.getByTestId('roles-table')).toBeVisible();
    await admin.getByRole('link', { name: 'Create a role' }).click();
    await expect(admin).toHaveURL(/\/admin\/roles\/new$/);
    await expect(admin.getByTestId('hydrated')).toBeAttached();
    const editor = admin.getByTestId('role-editor');
    await editor.getByLabel('Name').fill(ROLE_NAME);
    await expect(editor.getByTestId('permission-group-core')).toBeVisible();
    for (const permission of ROLE_PERMISSIONS)
      await editor.getByRole('checkbox', { name: permission, exact: true }).check();
    await recordStep(admin, '17-role-editor.png', `Role \`${ROLE_NAME}\` in the role editor`, [
      `Roles → Create a role: name \`${ROLE_NAME}\`, permissions ${ROLE_PERMISSIONS.map((p) => `\`${p}\``).join(' and ')} chosen from the registry, grouped by owner with descriptions.`,
    ]);
    await editor.getByRole('button', { name: 'Create role' }).click();
    await expect(admin).toHaveURL(/\/admin\/roles$/);
    const row = admin.getByTestId(`role-row-${ROLE_NAME}`);
    await expect(row).toBeVisible();
    await expect(row.locator('td').nth(1)).toHaveText(String(ROLE_PERMISSIONS.length));

    const roles = await getJson<RoleView[]>(admin.request, `${ADMIN_ORIGIN}/api/v1/roles`);
    const role = roles.find((r) => r.name === ROLE_NAME);
    expect(role?.isSystem).toBe(false);
    expect([...(role?.permissions ?? [])].sort()).toEqual([...ROLE_PERMISSIONS].sort());
    evidence.roleId = role?.id ?? null;

    await open(admin, `${ADMIN_ORIGIN}/admin/users`);
    const form = admin.getByTestId('create-user-form');
    await form.getByLabel('Email').fill(analystEmail);
    await form.getByLabel(/^Password/).fill(analystPassword);
    await form.getByLabel(ROLE_NAME, { exact: true }).check();
    await form.getByRole('button', { name: 'Create user' }).click();
    await expect(admin.getByTestId('create-user-status')).toContainText(`Created ${analystEmail}`);
    await recordStep(admin, '18-user-created.png', `User \`${analystEmail}\` with role Analyst`, [
      `Users and roles → Create user: \`${analystEmail}\` holding only \`${ROLE_NAME}\`.`,
    ]);

    const view = await checkpoint(
      'Role and user created',
      {
        tenant: 'done',
        sources: 'done',
        mappings: 'done',
        ingestion: 'done',
        dashboards: 'done',
        modules: evidence.module ? 'done' : 'not_needed',
        users: 'done',
        access: 'done',
      },
      '19-onboarding-complete.png',
    );
    expect(view.completed).toBe(8);
    await expect(admin.getByTestId('onboarding-progress')).toContainText('8 of 8 steps complete');

    // The platform tenant list shows the same progress.
    await open(admin, `${ADMIN_ORIGIN}/admin`);
    await expect(admin.getByTestId(`onboarding-open-${slug}`)).toHaveText('8 of 8');
    await recordStep(admin, '20-tenant-list.png', 'Platform tenant list: 8 of 8', [
      `The tenant list links \`${slug}\` to its onboarding with the same progress.`,
    ]);
  });

  test('10. the Analyst opens the portal URL from the last step, sees the page and no admin screen', async ({
    browser,
  }) => {
    // The portal link of step 8, as the administrator sees it on the Onboarding page.
    await open(admin, `${ADMIN_ORIGIN}/admin/onboarding`);
    const link = admin.getByTestId('onboarding-step-access').getByRole('link', {
      name: 'Open the portal',
    });
    const href = (await link.getAttribute('href')) ?? '';
    expect(href).toBe(`${tenantOrigin}/`);

    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    try {
      await page.goto(href);
      await expect(page).toHaveURL(new RegExp(`^${tenantOrigin}/sign-in`));
      await page.getByLabel('Email').fill(analystEmail);
      await page.getByLabel('Password').fill(analystPassword);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.getByTestId('signed-in-as')).toContainText(analystEmail);

      await page.goto(`${tenantOrigin}/`);
      const menu = page.getByRole('navigation', { name: 'Main menu' });
      await menu.getByRole('link', { name: PAGE_TITLE }).click();
      await expect(page).toHaveURL(new RegExp(`/${PAGE_KEY}$`));
      await expect(page.getByRole('heading', { level: 1, name: PAGE_TITLE })).toBeVisible();
      const kpi = page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value');
      await expect(kpi).toHaveText(String(expectedRecords));
      await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
      evidence.analyst.push({
        description: `Portal ${tenantOrigin}/${PAGE_KEY} from the menu`,
        expected: `heading "${PAGE_TITLE}", KPI ${expectedRecords}`,
        actual: `heading visible, KPI ${(await kpi.textContent()) ?? ''}`,
      });
      await recordStep(page, '21-analyst-portal.png', `Analyst on ${tenantOrigin}`, [
        `Opened the portal URL from step 8 (\`${href}\`), signed in as \`${analystEmail}\`; the menu lists \`${PAGE_TITLE}\`, which renders the KPI (${expectedRecords}) from the semantic query API.`,
      ]);

      const me = await getJson<{ permissions: string[] }>(
        page.request,
        `${tenantOrigin}/api/v1/auth/me`,
      );
      expect([...me.permissions].sort()).toEqual([...ROLE_PERMISSIONS].sort());
      evidence.analyst.push({
        description: 'GET /auth/me permissions',
        expected: ROLE_PERMISSIONS.join(', '),
        actual: [...me.permissions].sort().join(', '),
      });

      // The admin console: only the section the role's semantic.query opens; every other screen refused.
      await open(page, `${tenantOrigin}/admin`);
      const sections = await page
        .getByRole('navigation', { name: 'Admin sections' })
        .getByRole('link')
        .allTextContents();
      expect(sections).toEqual(['Records']);
      evidence.analyst.push({
        description: 'Admin console navigation',
        expected: 'Records only (opened by semantic.query)',
        actual: sections.join(', ') || '(none)',
      });
      const screens: [string, string][] = [
        ['/admin/onboarding', 'users.manage'],
        ['/admin/entity-types', 'entity_types.manage'],
        ['/admin/sources', 'sources.manage'],
        ['/admin/pages', 'pages.edit'],
        ['/admin/modules', 'modules.manage'],
        ['/admin/users', 'users.manage'],
        ['/admin/roles', 'roles.manage'],
        ['/admin/audit', 'audit.view'],
      ];
      for (const [path, permission] of screens) {
        await open(page, `${tenantOrigin}${path}`);
        await expect(page.getByTestId('forbidden'), path).toContainText(permission);
        evidence.analyst.push({
          description: `Admin screen ${path}`,
          expected: `refused, needs ${permission}`,
          actual: ((await page.getByTestId('forbidden').textContent()) ?? '').trim(),
        });
      }
      await open(page, `${tenantOrigin}/admin/roles`);
      await recordStep(page, '22-analyst-refused.png', 'Analyst refused the admin screens', [
        `Signed in as \`${analystEmail}\`: the console navigation lists only Records; Onboarding, Entity types, Sources, Pages, Modules, Users, Roles and Audit each answer with the permission they need.`,
      ]);

      const api: { description: string; send: () => Promise<APIResponse>; status: number }[] = [
        {
          description: 'GET /onboarding',
          send: () => page.request.get(`${tenantOrigin}/api/v1/onboarding`),
          status: 403,
        },
        {
          description: 'GET /users',
          send: () => page.request.get(`${tenantOrigin}/api/v1/users`),
          status: 403,
        },
        {
          description: 'POST /roles (grant itself more)',
          send: () =>
            page.request.post(`${tenantOrigin}/api/v1/roles`, {
              data: { name: `Escalated ${suffix}`, permissions: ['roles.manage'] },
            }),
          status: 403,
        },
        {
          description: 'GET /sources',
          send: () => page.request.get(`${tenantOrigin}/api/v1/sources`),
          status: 403,
        },
        {
          description: `POST /config/pages/${PAGE_KEY}/publish`,
          send: () => page.request.post(`${tenantOrigin}/api/v1/config/pages/${PAGE_KEY}/publish`),
          status: 403,
        },
        {
          description: 'POST /onboarding/steps/modules/not-needed',
          send: () =>
            page.request.post(`${tenantOrigin}/api/v1/onboarding/steps/modules/not-needed`),
          status: 403,
        },
      ];
      for (const check of api) {
        const res = await check.send();
        evidence.analyst.push({
          description: `API ${check.description}`,
          expected: String(check.status),
          actual: `${res.status()} ${(await res.text()).slice(0, 140)}`,
        });
        expect(res.status(), check.description).toBe(check.status);
      }
    } finally {
      await context.close();
    }
  });

  test('11. the audit log holds the role, user, module and not-needed actions', async () => {
    const page = await getJson<{ entries: AuditEntry[] }>(
      admin.request,
      `${ADMIN_ORIGIN}/api/v1/audit?limit=200`,
    );
    evidence.audit = page.entries;
    const actions = page.entries.map((e) => e.action);
    const expected = [
      'entity_types.create',
      'uploads.create',
      'sources.create',
      'parsers.create',
      'records.replay',
      'semantic.create',
      'config.publish',
      'onboarding.mark_not_needed',
      'roles.create',
      'users.create',
      ...(evidence.module ? ['modules.enable'] : []),
    ];
    for (const action of expected)
      expect(actions, `audit log should contain ${action}`).toContain(action);

    const roleCreate = page.entries.find((e) => e.action === 'roles.create');
    expect(JSON.stringify(roleCreate?.after)).toContain('semantic.query');
    expect(roleCreate?.actorType).toBe('platform_admin');
    const mark = page.entries.find((e) => e.action === 'onboarding.mark_not_needed');
    expect(mark?.targetId).toBe('modules');

    await open(admin, `${ADMIN_ORIGIN}/admin/audit`);
    await recordStep(admin, '23-audit-log.png', 'Audit log of the onboarding', [
      `${page.entries.length} audit rows for tenant \`${slug}\`; every action of the walkthrough is there (table in this README).`,
    ]);
  });

  test("12. tenant demo sees nothing of the new tenant's sources, pages, roles or users", async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: VIEWPORT, baseURL: DEMO_ORIGIN });
    try {
      const api = context.request;
      const signIn = await api.post('/api/v1/auth/sign-in', {
        data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
      });
      test.skip(!signIn.ok(), 'tenant demo is not seeded: run pnpm demo:seed or pnpm gate:05');

      const push = (description: string, expected: string, actual: string) => {
        evidence.isolation.push({ description, expected, actual });
      };

      const sources = await getJson<{ id: string; name: string }[]>(api, '/api/v1/sources');
      expect(sources.map((s) => s.id)).not.toContain(restSourceId);
      push(
        'GET /sources as the demo administrator',
        `no source ${restSourceId}`,
        `${sources.length} sources, none of ${slug}'s`,
      );

      const roles = await getJson<RoleView[]>(api, '/api/v1/roles');
      expect(roles.map((r) => r.id)).not.toContain(evidence.roleId);
      push(
        'GET /roles as the demo administrator',
        `no role ${evidence.roleId ?? ''}`,
        `${roles.length} roles: ${roles.map((r) => r.name).join(', ')}`,
      );

      const users = await getJson<UserView[]>(api, '/api/v1/users');
      expect(users.map((u) => u.email)).not.toContain(analystEmail);
      push(
        'GET /users as the demo administrator',
        `no ${analystEmail}`,
        `${users.length} users, none of ${slug}'s`,
      );

      const checks: { description: string; send: () => Promise<APIResponse>; status: number }[] = [
        {
          description: `GET /sources/${restSourceId} (${slug}'s REST source)`,
          send: () => api.get(`/api/v1/sources/${restSourceId}`),
          status: 404,
        },
        {
          description: `GET /sources/${restSourceId}/runs`,
          send: () => api.get(`/api/v1/sources/${restSourceId}/runs`),
          status: 404,
        },
        {
          description: `GET /config/pages/${PAGE_KEY} (${slug}'s published page)`,
          send: () => api.get(`/api/v1/config/pages/${PAGE_KEY}`),
          status: 404,
        },
        {
          description: `PUT /roles/${evidence.roleId ?? ''} (${slug}'s Analyst role)`,
          send: () =>
            api.put(`/api/v1/roles/${evidence.roleId ?? ''}`, {
              data: { name: `Taken ${suffix}` },
            }),
          status: 404,
        },
      ];
      for (const check of checks) {
        const res = await check.send();
        push(check.description, String(check.status), `${res.status()}`);
        expect(res.status(), check.description).toBe(check.status);
      }

      const view = await getJson<OnboardingView>(api, '/api/v1/onboarding');
      expect(view.tenant?.slug).toBe('demo');
      push('GET /onboarding as the demo administrator', 'tenant demo', view.tenant?.slug ?? '');

      const foreign = await api.post('/api/v1/auth/sign-in', {
        data: { email: analystEmail, password: analystPassword },
      });
      expect(foreign.ok(), `${analystEmail} must not sign in on demo.localhost`).toBe(false);
      push(`Sign-in on ${DEMO_ORIGIN} with ${slug}'s Analyst`, 'refused', String(foreign.status()));

      const page = await context.newPage();
      const signInPage = await page.request.post('/api/v1/auth/sign-in', {
        data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
      });
      await expectStatus(signInPage, [200, 201]);
      const response = await page.goto(`/${PAGE_KEY}`);
      expect(response?.status()).toBe(404);
      await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
      push(`Portal ${DEMO_ORIGIN}/${PAGE_KEY}`, '404', String(response?.status() ?? 0));
      await recordStep(page, '24-demo-isolation.png', `Tenant demo cannot see ${slug}`, [
        `Signed in as ${DEMO_ADMIN} on ${DEMO_ORIGIN}: \`${PAGE_KEY}\` is 404; the API lists none of ${slug}'s sources, roles or users and answers 404 for its source, runs, page and role.`,
      ]);
    } finally {
      await context.close();
    }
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

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const STATUS_MARK: Record<StepStatus, string> = { done: 'done', todo: 'todo', not_needed: 'n/a' };

const AUDIT_OF_INTEREST = new Set([
  'roles.create',
  'roles.update',
  'roles.delete',
  'users.create',
  'onboarding.mark_not_needed',
  'onboarding.unmark_not_needed',
  'modules.enable',
]);

function writeEvidence(): void {
  const date = evidence.startedAt.slice(0, 10);
  const passed = evidence.failures.length === 0;
  const progress = evidence.checkpoints
    .map(
      (c, i) =>
        `| ${i + 1} | ${cell(c.action)} | **${c.completed} of ${c.total}** | ${STEP_KEYS.map((k) => STATUS_MARK[c.statuses[k]]).join(' | ')} |${c.screenshot ? ` [${c.screenshot}](./${c.screenshot})` : ''} |`,
    )
    .join('\n');
  const last = evidence.checkpoints.at(-1);
  const keyAudit = evidence.audit
    .filter((e) => AUDIT_OF_INTEREST.has(e.action))
    .map(
      (e) =>
        `| ${e.at} | \`${e.action}\` | ${e.actorType} | ${e.targetType} \`${e.targetId ?? ''}\` | \`${cell(JSON.stringify(e.before ?? null))}\` | \`${cell(JSON.stringify(e.after ?? null)).slice(0, 300)}\` |`,
    )
    .join('\n');
  const allAudit = [...evidence.audit]
    .reverse()
    .map(
      (e) =>
        `| ${e.at} | \`${e.action}\` | ${e.actorType} | ${e.targetType} | \`${e.targetId ?? ''}\` |`,
    )
    .join('\n');

  const readme = `# Spec 05 gate evidence

Produced by \`pnpm gate:05\` (\`e2e/gate-05.spec.ts\`) on ${date} at ${evidence.startedAt}.

| | |
| --- | --- |
| Result | ${passed ? 'every step passed' : `FAILED: ${cell(evidence.failures.join('; '))}`} |
| Commit | \`${gitHead()}\` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; the REST stand-in (\`tooling/demo-server\`) on \`${DEMO_SERVER_URL}\`; tenant \`demo\` from \`pnpm demo:seed\`; Chromium ${VIEWPORT.width}x${VIEWPORT.height} |
| Tenant onboarded | \`${evidence.slug}\` ("${TENANT_NAME}") on \`${evidence.tenantOrigin}\` |
| Hosts | platform \`${ADMIN_ORIGIN}\`, new tenant \`${evidence.tenantOrigin}\`, demo \`${DEMO_ORIGIN}\` |
| Scenario | docs/specs/05-admin-onboarding.md, section 2 |

## Steps

${evidence.steps
  .map(
    (step, index) =>
      `${index + 1}. **${step.title}** ([${step.screenshot}](./${step.screenshot}))\n${step.notes.map((n) => `   - ${n}`).join('\n')}`,
  )
  .join('\n')}

## Onboarding progress after each action

Read from \`GET /onboarding\` after each action (waiting for the worker where a run was queued) and checked against the Onboarding page, whose progress line and per-step \`data-status\` matched every time. Statuses: done, todo, n/a (marked not needed). Progress never fell.

| # | Action | Progress | 1 tenant | 2 sources | 3 mappings | 4 ingestion | 5 dashboards | 6 modules | 7 users | 8 access | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${progress}

${
  last
    ? `Counts behind the final statuses:\n\n${STEP_KEYS.map((k) => `- **${k}**: ${last.details[k]}`).join('\n')}`
    : 'No checkpoint was recorded.'
}

## Runs

| Source | Trigger | Status | Fetched | Written | Merged | Rejected |
| --- | --- | --- | --- | --- | --- | --- |
${evidence.runs.map(({ source, run }) => `| ${source} | ${run.trigger} | ${run.status} | ${run.fetched} | ${run.written} | ${run.merged} | ${run.rejected} |`).join('\n')}

Typed \`${ENTITY_TYPE}\` records after the runs: ${evidence.records}. The CSV and the stand-in share most identifiers; the natural key \`identifier\` merges them, so the written counts of the two runs add up to the record total.

## The custom-role user

\`${ROLE_NAME}\` holds ${ROLE_PERMISSIONS.map((p) => `\`${p}\``).join(' and ')}; the user \`analyst@${evidence.slug}.local\` holds only that role.

| Check | Expected | Actual |
| --- | --- | --- |
${evidence.analyst.map((c) => `| ${cell(c.description)} | ${cell(c.expected)} | \`${cell(c.actual)}\` |`).join('\n')}

## Audit rows of the role, user, module and not-needed actions

| At | Action | Actor | Target | Before | After |
| --- | --- | --- | --- | --- | --- |
${keyAudit || '| | none recorded | | | | |'}

<details>
<summary>Every audit row of tenant \`${evidence.slug}\` (${evidence.audit.length}), oldest first</summary>

| At | Action | Actor | Target type | Target |
| --- | --- | --- | --- | --- |
${allAudit}

</details>

## Isolation: tenant \`demo\` sees nothing of \`${evidence.slug}\`

| Check | Expected | Actual |
| --- | --- | --- |
${evidence.isolation.map((c) => `| ${cell(c.description)} | ${cell(c.expected)} | \`${cell(c.actual)}\` |`).join('\n') || '| not run | | |'}

## Decisions a reviewer should know

- The slug is \`acme\` on a fresh environment; a re-run against kept data onboards \`acme-<suffix>\` instead, so every run starts from a tenant with nothing in it.
- Step 1 is done as soon as the tenant exists (T5.3), so a fresh tenant opens at 1 of 8 rather than with all eight open.
- Every step was carried out on a console screen. The only API calls the gate makes are reads (the checklist, run lists, record totals, the audit log) and the refused calls of the isolation and role checks.
- The CSV upload is mapped and parsed with Replay, and the REST source is run once before its mapping so the mapping editor has sample columns, then replayed: that is how the console orders an upload or a first run that arrives before a mapping. Progress stays level while one of two sources with runs is unmapped (step 3 needs every source with runs mapped).
- Building the page also publishes menu \`main\` from the builder's "Add to menu", which completes step 8 (tenant active, routed, published menu) before the users step; the portal URL is opened from step 8 at the end.
- Step 6 is first marked not needed (audit \`onboarding.mark_not_needed\`), then ${evidence.module ? `module \`${evidence.module.key}\` is enabled on the Modules screen, which makes it done: a done step stays done whether or not it is marked` : 'no customer module is loaded, so it stays not needed'}.
- "Cannot open the admin console" is checked as: the console navigation offers only Records, which \`semantic.query\` opens (a read-only records view), and every configuration screen and API answers with the permission it needs.

A person reviews this folder and ticks **Gate 5 passed** in \`PROGRESS.md\`; the test never does.
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'README.md'), readme);
  writeFileSync(
    resolve(EVIDENCE_DIR, 'onboarding-progress.json'),
    `${JSON.stringify({ tenant: evidence.slug, checkpoints: evidence.checkpoints }, null, 2)}\n`,
  );
}
