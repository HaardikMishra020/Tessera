import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type Page,
} from '@playwright/test';
import { scanForSql, type SqlScanResult } from './gate-01.no-sql';

/**
 * The Spec 01 gate scenario (docs/specs/01-metadata-core.md, section 2), end to end, with the
 * evidence a person reviews before ticking the gate written into docs/specs/evidence/01/.
 *
 * As the seeded platform administrator, acting on tenant A: entity types `party` and
 * `transaction` from their archetypes; the six counterparties uploaded and parsed so the
 * transaction references resolve; the 500-row fixture uploaded, mapped, replayed and counted;
 * metric `total_amount` and dimension `transaction.category`; a page with a KPI card, a horizontal
 * bar chart and a filterable table, plus a menu entry, both published. As tenant A's Viewer: the
 * page renders from semantic queries and the filter re-queries without a reload. As tenant B's
 * Tenant Admin: none of it exists. Every semantic query the widgets issued is captured and its
 * SQL fetched with `?explain=true`; the UI source tree is scanned for SQL keywords.
 *
 * Idempotent: `pnpm gate:01` runs it on a fresh environment, `pnpm test:e2e` on an existing one,
 * so every step tolerates the objects already existing (the replay then merges instead of
 * creating, which the count assertions allow for).
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ADMIN_ORIGIN = `http://admin.localhost:${WEB_PORT}`;
const TENANT_A_ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const TENANT_B_ORIGIN = `http://tenant-b.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local';
const ADMIN_PASSWORD = process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password';
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const VIEWER_A = 'viewer@tenant-a.local';
const ADMIN_B = 'admin@tenant-b.local';

const TYPE = 'transaction';
const PARTY_TYPE = 'party';
const METRIC = 'total_amount';
const DIMENSION = `${TYPE}.category`;
const PAGE_KEY = 'gate_overview';
const MENU_KEY = 'main';
const MENU_LABEL = 'Gate overview';

const ROOT = resolve(import.meta.dirname, '..');
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/01');
const TRANSACTIONS_FIXTURE = resolve(ROOT, 'fixtures/transactions-500.csv');
const PARTIES_FIXTURE = resolve(ROOT, 'fixtures/parties.csv');
const VIEWPORT = { width: 1280, height: 800 };

const partyMapping = {
  kind: 'mapping',
  entityType: PARTY_TYPE,
  skipRows: 0,
  columns: [
    { source: 'Identifier', target: 'identifier', transforms: [{ op: 'trim' }] },
    { source: 'Name', target: 'name', transforms: [{ op: 'trim' }] },
    { source: 'Type', target: 'party_type', transforms: [{ op: 'trim' }, { op: 'lower' }] },
  ],
  locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London', currency: 'GBP' },
};

/**
 * Amount and Currency are two columns but one money field. `concat` joins them ("1,234.50 EUR")
 * and money normalisation reads the ISO code out of the text and parses the number with the
 * locale's separators, so each record keeps its own currency; the locale's GBP is the fallback.
 */
const transactionMapping = {
  kind: 'mapping',
  entityType: TYPE,
  skipRows: 0,
  columns: [
    { source: 'Reference', target: 'reference', transforms: [{ op: 'trim' }] },
    {
      source: 'Date',
      target: 'occurred_at',
      transforms: [{ op: 'parse_date', format: 'dd/MM/yyyy' }],
    },
    {
      source: 'Amount',
      target: 'amount',
      transforms: [{ op: 'trim' }, { op: 'concat', columns: ['Currency'], separator: ' ' }],
    },
    { source: 'Counterparty', target: 'counterparty', transforms: [{ op: 'trim' }] },
    { source: 'Category', target: 'category', transforms: [{ op: 'trim' }, { op: 'lower' }] },
  ],
  locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London', currency: 'GBP' },
};

const metricDefinition = {
  key: METRIC,
  name: 'Total amount',
  entityType: TYPE,
  aggregation: 'sum',
  field: 'amount',
  format: { kind: 'money', currency: 'GBP' },
};

const dimensionDefinition = {
  key: DIMENSION,
  name: 'Category',
  entityType: TYPE,
  field: 'category',
};

const pageDocument = {
  kind: 'page',
  key: PAGE_KEY,
  title: 'Gate overview',
  permission: 'pages.view',
  filters: [{ dimension: DIMENSION, type: 'in', label: 'Category' }],
  layout: { columns: 12 },
  widgets: [
    {
      type: 'kpi_card',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      query: { metrics: [METRIC], dimensions: [] },
      options: { title: 'Total amount' },
    },
    {
      type: 'bar_chart',
      x: 4,
      y: 0,
      w: 8,
      h: 5,
      query: {
        metrics: [METRIC],
        dimensions: [DIMENSION],
        orderBy: [{ ref: METRIC, dir: 'desc' }],
      },
      options: { title: 'Total amount by category', orientation: 'horizontal' },
    },
    {
      type: 'table',
      x: 0,
      y: 5,
      w: 12,
      h: 6,
      query: {
        metrics: [METRIC],
        dimensions: [DIMENSION],
        orderBy: [{ ref: METRIC, dir: 'desc' }],
        limit: 100,
      },
      options: { title: 'Total amount by category' },
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// Fixture expectations, computed from the file so the assertions follow the data, not a comment.
// ---------------------------------------------------------------------------------------------

interface FixtureExpectations {
  rows: number;
  /** Verbatim duplicates collapse into one raw record at upload (content hash, T1.8). */
  rawRecords: number;
  verbatimDuplicates: number;
  distinctReferences: number;
  badDates: number;
  /** Raw records that parse: written on a first run, merged on a repeat. */
  accepted: number;
  counterparties: string[];
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else cell += ch;
  }
  cells.push(cell);
  return cells;
}

function isValidDdMmYyyy(text: string): boolean {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!m) return false;
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function readFixtureExpectations(): FixtureExpectations {
  const lines = readFileSync(TRANSACTIONS_FIXTURE, 'utf8').trim().split(/\r?\n/);
  const header = parseCsvLine(lines[0] ?? '');
  const column = (name: string): number => {
    const index = header.indexOf(name);
    if (index === -1) throw new Error(`fixture has no column ${name}`);
    return index;
  };
  const [refCol, dateCol, partyCol] = [column('Reference'), column('Date'), column('Counterparty')];
  const rows = lines.slice(1);
  const distinctLines = [...new Set(rows)].map(parseCsvLine);
  const badDates = distinctLines.filter((cells) => !isValidDdMmYyyy(cells[dateCol] ?? '')).length;
  return {
    rows: rows.length,
    rawRecords: distinctLines.length,
    verbatimDuplicates: rows.length - distinctLines.length,
    distinctReferences: new Set(rows.map((line) => parseCsvLine(line)[refCol])).size,
    badDates,
    accepted: distinctLines.length - badDates,
    counterparties: [...new Set(distinctLines.map((cells) => cells[partyCol] ?? ''))].sort(),
  };
}

// ---------------------------------------------------------------------------------------------
// Evidence collected while the scenario runs and written at the end.
// ---------------------------------------------------------------------------------------------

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

interface CapturedQuery {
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

interface Evidence {
  startedAt: string;
  steps: { title: string; screenshot: string; notes: string[] }[];
  partyRun?: RunView;
  transactionRun?: RunView;
  queries: CapturedQuery[];
  crossTenant: CrossTenantCheck[];
  scan?: SqlScanResult;
  failures: string[];
}

const evidence: Evidence = {
  startedAt: new Date().toISOString(),
  steps: [],
  queries: [],
  crossTenant: [],
  failures: [],
};
const fixture = readFixtureExpectations();
/** Request bodies the portal sent to the semantic query API, keyed by canonical JSON. */
const issuedQueries = new Map<string, unknown>();

async function recordStep(page: Page, file: string, title: string, notes: string[] = []) {
  await page.screenshot({ path: resolve(EVIDENCE_DIR, file), fullPage: false });
  evidence.steps.push({ title, screenshot: file, notes });
}

function describeRun(run: RunView): string {
  return `status ${run.status}, raw ${run.fetched}, written ${run.written}, merged ${run.merged}, rejected ${run.rejected}`;
}

// ---------------------------------------------------------------------------------------------
// Admin console helpers (same test ids as e2e/admin.spec.ts).
// ---------------------------------------------------------------------------------------------

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${ADMIN_ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function fillJson(page: Page, testId: string, document: unknown): Promise<void> {
  await page.getByTestId(testId).fill(JSON.stringify(document, null, 2));
}

async function expectStatus(res: APIResponse, allowed: number[]): Promise<void> {
  if (!allowed.includes(res.status()))
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
}

async function ensureEntityType(page: Page, archetype: string): Promise<boolean> {
  await open(page, '/admin/entity-types');
  await expect(page.getByTestId('entity-type-list')).toBeVisible();
  if ((await page.getByTestId(`entity-type-${archetype}`).count()) > 0) return false;
  await open(page, '/admin/entity-types/new');
  // Choosing an archetype fills the empty key, name and fields from it (Spec 09, R9.7).
  await page.getByTestId('entity-type-archetype').selectOption(archetype);
  await expect(page.getByTestId('entity-type-key')).toHaveValue(archetype);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/entity-types/${archetype}$`));
  return true;
}

/** Runs of the type, newest first: the order the uploads screen lists them in. */
async function listRuns(api: APIRequestContext, typeKey: string): Promise<RunView[]> {
  const res = await api.get(`${ADMIN_ORIGIN}/api/v1/entity-types/${typeKey}/uploads?limit=20`);
  await expectStatus(res, [200]);
  return (await res.json()) as RunView[];
}

/** Waits for the worker to finish a replay newer than `previousId` and returns the run. */
async function waitForReplay(page: Page, typeKey: string, previousId?: string): Promise<RunView> {
  let run: RunView | undefined;
  await expect
    .poll(
      async () => {
        run = (await listRuns(page.request, typeKey)).find((r) => r.trigger === 'replay');
        if (!run || run.id === previousId) return 'pending';
        return run.status;
      },
      { timeout: 180_000, intervals: [1000, 2000, 3000] },
    )
    .toMatch(/^(succeeded|failed)$/);
  if (!run) throw new Error(`no replay run for ${typeKey}`);
  expect(run.error, `replay of ${typeKey} failed`).toBeNull();
  expect(run.status).toBe('succeeded');
  return run;
}

/**
 * Upload a file, preview and save the mapping, replay the upload and wait for the worker's report.
 * A re-upload of the same file creates no raw records (R1.21: content hash), so on a re-run the
 * upload is skipped and the run that holds the file's raw records is the one replayed.
 */
async function uploadAndParse(
  page: Page,
  typeKey: string,
  file: string,
  mapping: unknown,
  previewRows: number,
): Promise<{ upload: RunView; replay: RunView }> {
  const filename = basename(file);
  const holdsFile = (r: RunView): boolean =>
    r.trigger === 'upload' && r.metadata['filename'] === filename && r.fetched > 0;
  const before = await listRuns(page.request, typeKey);
  const previousReplay = before.find((r) => r.trigger === 'replay');

  await open(page, `/admin/uploads/${typeKey}`);
  if (!before.some(holdsFile)) {
    await page.getByLabel('CSV or XLSX file').setInputFiles(file);
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByTestId('upload-status')).toContainText('Uploaded');
    await expect(page.getByTestId('upload-run').first()).toBeVisible();
  }
  const runs = await listRuns(page.request, typeKey);
  const uploadIndex = runs.findIndex(holdsFile);
  const upload = runs[uploadIndex];
  if (!upload) throw new Error(`no upload run holding ${filename} for ${typeKey}`);

  // The preview reads the latest upload, which may be an empty re-upload on a repeated run.
  const latestUpload = runs.find((r) => r.trigger === 'upload');
  const expectedPreview = Math.min(previewRows, latestUpload?.fetched ?? 0);
  await page.getByTestId('mapping-view-json').click();
  await fillJson(page, 'mapping-text', mapping);
  await page.getByTestId('mapping-preview').click();
  await expect(page.getByTestId('mapping-preview-summary')).toContainText(
    `${expectedPreview} rows previewed`,
  );
  expect(await page.getByTestId('preview-row').count()).toBe(expectedPreview);
  if (typeKey === TYPE) {
    await recordStep(page, '04-transaction-mapping-preview.png', 'Transaction mapping previewed', [
      `Mapping: ${transactionMapping.columns.map((c) => `${c.source} → ${c.target}`).join(', ')}.`,
      "Amount and Currency are joined with `concat` so money normalisation keeps each row's currency.",
      `${expectedPreview} rows previewed from the latest upload.`,
    ]);
  }
  await page.getByTestId('mapping-save').click();
  await expect(page.getByTestId('mapping-status')).toContainText(/Saved mapping version \d+/);

  // Rows on the screen are in the API's order, so the run's index is its Replay button's index.
  await open(page, `/admin/uploads/${typeKey}`);
  const row = page.getByTestId('upload-run').nth(uploadIndex);
  await expect(row).toContainText(filename);
  await row.getByTestId('replay-run').click();
  await expect(row.getByTestId('replay-run-status')).toContainText('Replay queued');
  const replay = await waitForReplay(page, typeKey, previousReplay?.id);
  await open(page, `/admin/uploads/${typeKey}`);
  await expect(page.getByTestId('upload-run-status').first()).toHaveText('succeeded');
  return { upload, replay };
}

/** Create a definition through its screen, or save it over the existing one on a re-run. */
async function ensureDefinition(
  page: Page,
  kind: 'metrics' | 'dimensions',
  definition: { key: string },
): Promise<void> {
  await open(page, '/admin/semantic');
  const exists = (await page.getByTestId(`${kind}-${definition.key}`).count()) > 0;
  await open(
    page,
    exists ? `/admin/semantic/${kind}/${definition.key}` : `/admin/semantic/${kind}/new`,
  );
  await page.getByTestId('definition-editor-tab-json').click();
  await fillJson(page, 'definition-editor-text', definition);
  await page.getByRole('button', { name: exists ? 'Save' : 'Create' }).click();
  if (exists) await expect(page.getByTestId('definition-editor-saved')).toHaveText('Saved');
  await expect(page).toHaveURL(new RegExp(`/admin/semantic/${kind}/${definition.key}$`));
}

/** Save a page or menu draft through its screen (new or existing) and publish it. */
async function saveAndPublish(
  page: Page,
  kind: 'pages' | 'menus',
  document: { key: string },
): Promise<void> {
  await open(page, `/admin/${kind}`);
  const exists = (await page.getByTestId(`${kind}-${document.key}`).count()) > 0;
  await open(page, exists ? `/admin/${kind}/${document.key}` : `/admin/${kind}/new`);
  // Menus open on the Form tab (Spec 09); pages keep the plain JSON editor.
  if (kind === 'menus') await page.getByTestId('config-editor-tab-json').click();
  await fillJson(page, 'config-editor-text', document);
  await page.getByRole('button', { name: 'Save draft' }).click();
  if (exists) await expect(page.getByTestId('config-editor-saved')).toHaveText('Saved');
  await expect(page).toHaveURL(new RegExp(`/admin/${kind}/${document.key}$`));
  await expect(page.getByTestId('config-versions')).toContainText('unpublished changes');
  await page.getByTestId('publish').click();
  await expect(page.getByTestId('publish-status')).toContainText(/Published version \d+/);
  await expect(page.getByTestId('config-versions')).not.toContainText('unpublished changes');
}

/** The tenant's `main` menu with this page in it, keeping any items other suites added. */
async function menuWithGatePage(
  api: APIRequestContext,
): Promise<{ key: string; items: unknown[] }> {
  const res = await api.get(`${ADMIN_ORIGIN}/api/v1/config/menus/${MENU_KEY}?state=draft`);
  let items: { label: string; pageKey?: string }[] = [];
  if (res.ok()) {
    const body = (await res.json()) as { document: { items: typeof items } };
    items = body.document.items;
  }
  if (!items.some((item) => item.pageKey === PAGE_KEY))
    items = [{ label: MENU_LABEL, pageKey: PAGE_KEY }, ...items];
  return { kind: 'menu', key: MENU_KEY, items } as { key: string; items: unknown[] };
}

async function signInApi(api: APIRequestContext, origin: string, email: string): Promise<void> {
  await expectStatus(
    await api.post(`${origin}/api/v1/auth/sign-in`, { data: { email, password: TENANT_PASSWORD } }),
    [200, 201],
  );
}

async function viewerPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, baseURL: TENANT_A_ORIGIN });
  const page = await context.newPage();
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().includes('/api/v1/semantic/query')) return;
    const body: unknown = request.postDataJSON();
    issuedQueries.set(JSON.stringify(body), body);
  });
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(VIEWER_A);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(VIEWER_A);
  return page;
}

// ---------------------------------------------------------------------------------------------
// The scenario.
// ---------------------------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('Spec 01 gate', () => {
  test.setTimeout(300_000);
  let admin: Page;

  test.beforeAll(async ({ browser }) => {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    const context = await browser.newContext({ viewport: VIEWPORT });
    admin = await context.newPage();
  });

  test.afterEach(({ browserName }, testInfo) => {
    if (browserName && testInfo.status !== testInfo.expectedStatus)
      evidence.failures.push(`${testInfo.title}: ${testInfo.error?.message ?? 'failed'}`);
  });

  test.afterAll(async () => {
    await admin.context().close();
    writeEvidence();
  });

  test('1. the platform administrator signs in and acts on tenant A', async () => {
    await open(admin, '/');
    await admin.getByLabel('Email').fill(ADMIN_EMAIL);
    await admin.getByLabel('Password').fill(ADMIN_PASSWORD);
    await admin.getByRole('button', { name: 'Sign in' }).click();
    await expect(admin.getByTestId('signed-in-as')).toContainText(ADMIN_EMAIL);
    await expect(admin.getByTestId('tenant-tenant-a')).toBeVisible();
    await expect(admin.getByTestId('tenant-tenant-b')).toBeVisible();
    await admin.getByLabel('Tenant to act on').selectOption('tenant-a');
    await admin.getByRole('button', { name: 'Act as tenant' }).click();
    await expect(admin.getByTestId('acting-tenant')).toContainText('(tenant-a)');
    await recordStep(admin, '01-admin-act-as.png', 'Platform administrator acts on tenant A', [
      `Signed in as ${ADMIN_EMAIL} on ${ADMIN_ORIGIN}; both seeded tenants listed; acting on tenant-a.`,
    ]);
  });

  test('2. entity types party and transaction exist from their archetypes', async () => {
    // The transaction archetype references party and item, so both must exist first.
    const createdParty = await ensureEntityType(admin, PARTY_TYPE);
    const createdItem = await ensureEntityType(admin, 'item');
    const createdTransaction = await ensureEntityType(admin, TYPE);
    await open(admin, `/admin/entity-types/${TYPE}`);
    await admin.getByTestId('entity-type-editor-tab-json').click();
    const editor = admin.getByTestId('entity-type-editor-text');
    for (const field of [
      '"reference"',
      '"occurred_at"',
      '"amount"',
      '"counterparty"',
      '"category"',
    ])
      await expect(editor).toHaveValue(new RegExp(field));
    await expect(editor).toHaveValue(/"naturalKey":\s*\[\s*"reference"\s*\]/);
    await recordStep(
      admin,
      '02-entity-type-transaction.png',
      'Entity type transaction from its archetype',
      [
        `party ${createdParty ? 'created' : 'already existed'}; item ${createdItem ? 'created' : 'already existed'} (the archetype references it); transaction ${createdTransaction ? 'created' : 'already existed'}.`,
        'Fields kept from the archetype: reference (natural key), occurred_at (date), amount (money), counterparty (reference to party), item, quantity, category, status.',
      ],
    );
  });

  test('3. the counterparties are uploaded so the references resolve', async () => {
    const { replay: run } = await uploadAndParse(
      admin,
      PARTY_TYPE,
      PARTIES_FIXTURE,
      partyMapping,
      fixture.counterparties.length,
    );
    evidence.partyRun = run;
    expect(run.fetched).toBe(fixture.counterparties.length);
    expect(run.rejected).toBe(0);
    expect(run.written + run.merged).toBe(fixture.counterparties.length);
    await recordStep(admin, '03-party-upload.png', 'Counterparties uploaded and parsed', [
      `fixtures/parties.csv: ${fixture.counterparties.join(', ')}, mapped to the party type's natural key \`identifier\`.`,
      `Replay run: ${describeRun(run)}.`,
    ]);
  });

  test('4. the 500-row fixture is uploaded, mapped, parsed and counted', async () => {
    const { upload, replay: run } = await uploadAndParse(
      admin,
      TYPE,
      TRANSACTIONS_FIXTURE,
      transactionMapping,
      50,
    );
    evidence.transactionRun = run;
    expect(run.fetched, 'raw records (verbatim duplicates collapse on upload)').toBe(
      fixture.rawRecords,
    );
    expect(run.rejected, 'rows with a date that is not dd/MM/yyyy').toBe(fixture.badDates);
    expect(run.written + run.merged, 'typed records written or merged').toBe(fixture.accepted);

    expect(upload.metadata['rows']).toBe(fixture.rows);
    expect(upload.metadata['duplicates']).toBe(fixture.verbatimDuplicates);

    const rejected = await admin.request.get(
      `${ADMIN_ORIGIN}/api/v1/entity-types/${TYPE}/records/rejected`,
    );
    await expectStatus(rejected, [200]);
    const rejectedText = await rejected.text();
    expect(rejectedText).toContain('parse_date');

    await recordStep(admin, '05-transaction-runs.png', 'Transaction upload parsed by the worker', [
      `fixtures/transactions-500.csv: ${fixture.rows} rows, ${fixture.distinctReferences} distinct references, ${fixture.verbatimDuplicates} verbatim duplicates, ${fixture.badDates} bad dates.`,
      `Upload run: ${upload.metadata['rows']} rows read, ${upload.metadata['duplicates']} verbatim duplicate rows collapsed, ${upload.fetched} raw records.`,
      `Replay run: ${describeRun(run)}. Every rejection names the \`parse_date\` failure.`,
    ]);
  });

  test('5. metric total_amount and dimension transaction.category are defined', async () => {
    await ensureDefinition(admin, 'metrics', metricDefinition);
    await ensureDefinition(admin, 'dimensions', dimensionDefinition);
    await open(admin, '/admin/semantic');
    await expect(admin.getByTestId(`metrics-${METRIC}`)).toBeVisible();
    await expect(admin.getByTestId(`dimensions-${DIMENSION}`)).toBeVisible();
    await recordStep(admin, '06-semantic-definitions.png', 'Metric and dimension defined', [
      `Metric \`${METRIC}\`: sum of ${TYPE}.amount, money format. Dimension \`${DIMENSION}\`: ${TYPE}.category.`,
      'Both through the admin semantic screens (create on a fresh environment, save on a re-run).',
    ]);
  });

  test('6. the page and the menu are saved and published', async () => {
    await saveAndPublish(admin, 'pages', pageDocument);
    await expect(admin.getByTestId('preview-link')).toHaveAttribute(
      'href',
      `${TENANT_A_ORIGIN}/${PAGE_KEY}?preview=1`,
    );
    await recordStep(admin, '07-page-published.png', 'Page published from the admin console', [
      `Page \`${PAGE_KEY}\`: kpi_card (${METRIC}), horizontal bar_chart (${METRIC} by ${DIMENSION}), table (${METRIC} by ${DIMENSION}), page filter \`in\` on ${DIMENSION}.`,
    ]);
    await saveAndPublish(admin, 'menus', await menuWithGatePage(admin.request));
    await recordStep(admin, '08-menu-published.png', 'Menu published with the page entry', [
      `Menu \`${MENU_KEY}\` carries "${MENU_LABEL}" → ${PAGE_KEY}; other items already in the menu were kept.`,
    ]);
  });

  test('7. the Viewer of tenant A sees the page rendered from semantic queries', async ({
    browser,
  }) => {
    const page = await viewerPage(browser);
    await page.goto(`/${PAGE_KEY}`);
    await expect(page.getByRole('heading', { name: pageDocument.title })).toBeVisible();

    const kpi = page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value');
    // Tenant A has no reporting currency, so the money total is split by currency (Spec 02, R2.22):
    // one value per currency in the KPI, a currency column in the table, one series per currency.
    await expect(kpi).toHaveText(/£[\d,]+\.\d{2}/);
    const chart = page.locator('[data-widget-type="bar_chart"]');
    await expect(chart.locator('svg.recharts-surface[role="application"]')).toBeVisible();
    const bars = chart.locator('.recharts-bar-rectangle');
    await expect.poll(() => bars.count()).toBeGreaterThan(1);
    const rows = page.locator('[data-widget-type="table"] tbody tr');
    await expect.poll(() => rows.count()).toBeGreaterThan(1);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    await expect(
      page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: MENU_LABEL }),
    ).toBeVisible();

    const kpiBefore = await kpi.textContent();
    const rowsBefore = await rows.count();
    await recordStep(page, '09-portal-page.png', 'Viewer opens the published page on tenant-a', [
      `Signed in as ${VIEWER_A} on ${TENANT_A_ORIGIN}. KPI ${kpiBefore}; ${await bars.count()} bars; ${rowsBefore} table rows; no widget in an error state.`,
    ]);

    // Change the category filter: the widgets re-query in place, the document is not reloaded.
    await page.evaluate(() => {
      (window as unknown as { __gateMarker?: boolean }).__gateMarker = true;
    });
    const filters = page.getByTestId('page-filters');
    const category = filters.getByLabel('Category');
    const firstChoice = (await category.locator('option').first().getAttribute('value')) ?? '';
    expect(firstChoice).not.toBe('');
    await category.selectOption([firstChoice]);
    // One row per currency of the chosen category (GBP, and EUR where the category has any).
    await expect(rows.filter({ hasNotText: firstChoice })).toHaveCount(0);
    await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(1);
    await expect.poll(() => rows.count()).toBeLessThanOrEqual(2);
    await expect(rows.first()).toContainText(firstChoice);
    await expect(kpi).not.toHaveText(kpiBefore ?? '');
    await expect(page).toHaveURL(new RegExp(`/${PAGE_KEY}\\?.*f\\.${DIMENSION}=${firstChoice}`));
    expect(
      await page.evaluate(() => (window as unknown as { __gateMarker?: boolean }).__gateMarker),
      'the page must not have reloaded',
    ).toBe(true);
    await recordStep(
      page,
      '10-portal-filtered.png',
      'Category filter re-queries without a reload',
      [
        `Filter Category = ${firstChoice}: KPI ${await kpi.textContent()}, ${await rows.count()} table row(s), one per currency, ${await bars.count()} bar(s); URL carries \`f.${DIMENSION}=${firstChoice}\`; the window marker set before the change survived, so no navigation happened.`,
      ],
    );

    // Every query the widgets issued, with the SQL the API compiled for it (RLS adds the tenant).
    const api = await browser.newContext({ baseURL: TENANT_A_ORIGIN });
    try {
      await signInApi(api.request, TENANT_A_ORIGIN, VIEWER_A);
      for (const body of issuedQueries.values()) {
        const res = await api.request.post('/api/v1/semantic/query?explain=true', { data: body });
        await expectStatus(res, [200]);
        const result = (await res.json()) as { sql: string; rows: unknown[] };
        expect(result.sql).toMatch(/\bselect\b/i);
        expect(result.sql, 'the compiled SQL carries no tenant predicate').not.toMatch(/tenant/i);
        evidence.queries.push({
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

  test('8. the UI source tree contains no SQL', () => {
    const scan = scanForSql(ROOT);
    evidence.scan = scan;
    expect(scan.filesScanned).toBeGreaterThan(0);
    expect(scan.matches, JSON.stringify(scan.matches, null, 2)).toEqual([]);
  });

  test("9. tenant B's Tenant Admin cannot see or query any of it", async ({ browser }) => {
    const context = await browser.newContext({ viewport: VIEWPORT, baseURL: TENANT_B_ORIGIN });
    const page = await context.newPage();
    await signInApi(page.request, TENANT_B_ORIGIN, ADMIN_B);

    const checks: {
      description: string;
      request: () => Promise<APIResponse>;
      status: number;
      contains?: string;
    }[] = [
      {
        description: `GET /config/pages/${PAGE_KEY} (tenant A's published page)`,
        request: () => page.request.get(`/api/v1/config/pages/${PAGE_KEY}`),
        status: 404,
      },
      {
        description: `GET /entity-types/${TYPE} (tenant A's entity type)`,
        request: () => page.request.get(`/api/v1/entity-types/${TYPE}`),
        status: 404,
      },
      {
        description: `GET /entity-types/${TYPE}/records (tenant A's records)`,
        request: () => page.request.get(`/api/v1/entity-types/${TYPE}/records`),
        status: 404,
      },
      {
        description: `POST /semantic/query naming ${METRIC} (tenant A's metric)`,
        request: () =>
          page.request.post('/api/v1/semantic/query', {
            data: { metrics: [METRIC], dimensions: [] },
          }),
        status: 400,
        contains: 'unknown_metric',
      },
    ];
    for (const check of checks) {
      const res = await check.request();
      const body = await res.text();
      evidence.crossTenant.push({ description: check.description, status: res.status(), body });
      expect(res.status(), check.description).toBe(check.status);
      if (check.contains) expect(body, check.description).toContain(check.contains);
    }

    const response = await page.goto(`/${PAGE_KEY}`);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
    await expect(page.locator('.tessera-widget')).toHaveCount(0);
    evidence.crossTenant.push({
      description: `Portal ${TENANT_B_ORIGIN}/${PAGE_KEY} in the browser`,
      status: response?.status() ?? 0,
      body: 'Not found page, no widgets',
    });
    await recordStep(
      page,
      '11-tenant-b-refused.png',
      "Tenant B's Tenant Admin is refused tenant A's page",
      [
        `Signed in as ${ADMIN_B} on ${TENANT_B_ORIGIN}: the page is 404 in the portal; the API answers 404 for the page, the entity type and its records, and 400 unknown_metric for a query naming ${METRIC}.`,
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
    limit?: number;
    filters?: unknown[];
  };
  if (!query.metrics || query.metrics.length === 0) return 'page filter choices';
  if ((query.dimensions ?? []).length === 0) return 'kpi_card';
  return query.limit !== undefined ? 'table' : 'bar_chart';
}

function gitHead(): string {
  try {
    return execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown (not a git checkout)';
  }
}

function runRow(label: string, run: RunView | undefined): string {
  if (!run) return `| ${label} | not run | | | | |`;
  return `| ${label} | ${run.status} | ${run.fetched} | ${run.written} | ${run.merged} | ${run.rejected} |`;
}

function writeEvidence(): void {
  const date = evidence.startedAt.slice(0, 10);
  const passed = evidence.failures.length === 0;
  const readme = `# Spec 01 gate evidence

Produced by \`pnpm gate:01\` (\`e2e/gate-01.spec.ts\`) on ${date} at ${evidence.startedAt}.

| | |
| --- | --- |
| Result | ${passed ? 'every step passed' : `FAILED: ${evidence.failures.join('; ')}`} |
| Commit | \`${gitHead()}\` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; Chromium ${VIEWPORT.width}x${VIEWPORT.height} |
| Hosts | admin \`${ADMIN_ORIGIN}\`, tenant A \`${TENANT_A_ORIGIN}\`, tenant B \`${TENANT_B_ORIGIN}\` |
| Scenario | docs/specs/01-metadata-core.md, section 2 |

## Steps

${evidence.steps
  .map(
    (step, index) =>
      `${index + 1}. **${step.title}** ([${step.screenshot}](./${step.screenshot}))\n${step.notes.map((n) => `   - ${n}`).join('\n')}`,
  )
  .join('\n')}

## Record counts

Expected values are computed from the fixture by the test itself (\`readFixtureExpectations\`), not hard-coded.

| Fixture \`transactions-500.csv\` | |
| --- | --- |
| Rows in the file | ${fixture.rows} |
| Distinct references | ${fixture.distinctReferences} |
| Verbatim duplicate rows (collapse into one raw record each at upload) | ${fixture.verbatimDuplicates} |
| Rows with a date that is not \`dd/MM/yyyy\` (rejected) | ${fixture.badDates} |
| Raw records expected | ${fixture.rawRecords} |
| Typed records expected (written on a fresh environment, merged on a re-run) | ${fixture.accepted} |

| Run | Status | Raw records | Written | Merged | Rejected |
| --- | --- | --- | --- | --- | --- |
${runRow(`party replay (\`parties.csv\`, ${fixture.counterparties.length} counterparties)`, evidence.partyRun)}
${runRow('transaction replay (`transactions-500.csv`)', evidence.transactionRun)}

## Cross-tenant checks (tenant B's Tenant Admin)

| Check | Status | Response |
| --- | --- | --- |
${evidence.crossTenant.map((c) => `| ${c.description} | ${c.status} | \`${c.body.replace(/\|/g, '\\|').slice(0, 160)}\` |`).join('\n')}

## Semantic queries

Every query the widgets issued and the SQL the API ran for it is in [query-log.md](./query-log.md), together with the result of the SQL scan of the UI source tree.

## Decisions a reviewer should know

- Everything in the scenario went through the admin console screens; the API was used only to read back run status (the console shows it after a reload, polling is easier against the API with the same session) and the current \`main\` menu draft before adding the page to it through the menu screen.
- The transaction archetype keeps its fields \`item\`, \`quantity\` and \`status\`, which the fixture does not fill; the gate names date, amount, counterparty and category, and those are mapped.
- Amount and Currency are two columns feeding one money field: the mapping joins them with \`concat\` and money normalisation reads the ISO code from the text, so GBP and EUR rows keep their currency. Tenant A has no reporting currency or rate table, so since Spec 02 (T2.18, R2.22) the metric never adds the two: the KPI shows one total per currency, the table one row per category and currency, the chart one series per currency.

A person reviews this folder and ticks **Gate 1 passed** in \`PROGRESS.md\`; the test never does.
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'README.md'), readme);

  const scan = evidence.scan;
  const queryLog = `# Spec 01 gate: query log

Page \`${PAGE_KEY}\` on tenant A, opened by \`${VIEWER_A}\` on ${evidence.startedAt}. The portal captured every \`POST /api/v1/semantic/query\` body the widgets and the page filter sent (\`page.on('request')\`); each distinct body was then sent again as the Viewer with \`?explain=true\`, which returns the SQL the API compiled and ran.

## Isolation

The SQL below names no tenant: it has no \`tenant_id\` predicate and no tenant parameter. Isolation comes from the row-level security policies on every tenant-scoped table, applied because the API runs each query inside \`tenantScope()\` (docs/specs/01-metadata-core.md, R1.8, R1.9; T1.10 change log). The same queries from tenant B's session answer 400 \`unknown_metric\` because tenant B's semantic model has no such metric (see README.md, cross-tenant checks).

## Queries

${evidence.queries
  .map(
    (q, index) => `### ${index + 1}. ${q.widget} (${q.rows} row${q.rows === 1 ? '' : 's'})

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
