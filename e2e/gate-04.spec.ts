import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
} from '@playwright/test';
import { pageSchema, type Page as PageDocument } from '@tessera/schemas';
import { scanForSql, type SqlScanResult } from './gate-01.no-sql';

/**
 * The Spec 04 gate scenario (docs/specs/04-dashboard-builder.md, section 2), end to end, on the
 * seeded `demo` tenant (`pnpm demo:seed`), with the evidence a person reviews before ticking the
 * gate written into docs/specs/evidence/04/ when GATE_EVIDENCE=1 (set by `pnpm gate:04`). Without
 * the variable every assertion and screenshot still runs, into the Playwright output folder, so
 * `pnpm test:e2e` never rewrites the committed evidence.
 *
 * The demo tenant's administrator starts a blank page from the pages list and, with no JSON
 * editing, adds a KPI card (`total_amount`), a line chart (`total_amount` by month of
 * `transaction.occurred_at`), a bar chart (`record_count` by `transaction.category`, highest
 * first, top 5) and a table (`total_amount` by `party.region`), each query built from the semantic
 * catalog in the inspector; sets display options from the generated options form; resizes and
 * moves the widgets with the pointer and the keyboard, with undo and redo; adds a category filter
 * and a date-range filter; previews with live data and tries the category filter in the preview;
 * shows the JSON view round trip; saves, publishes and adds the page to the menu. The stored page
 * document validates against `pageSchema` and holds no SQL. The Viewer then opens the page from
 * the menu on demo.localhost and filters it; the Viewer is refused the builder and the
 * configuration API; tenant A cannot see the page; the UI source tree holds no SQL (R4.13).
 *
 * Re-runnable: each run builds a page under a fresh key (`cash_overview_<run>`); pages and menu
 * entries left by earlier runs of this spec are removed in `beforeAll`.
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
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/04');
const OUTPUT_DIR = WRITE_EVIDENCE ? EVIDENCE_DIR : resolve(ROOT, 'test-results/gate-04');
const VIEWPORT = { width: 1440, height: 900 };

/** The gate names page `cash_overview`; each run appends a suffix so a rerun never collides. */
const KEY_PREFIX = 'cash_overview_';
const PAGE_KEY = `${KEY_PREFIX}${Date.now().toString(36)}`;
const PAGE_TITLE = 'Cash overview';
const MENU_KEY = 'main';
/** The time range the line chart is given; the demo documents use the same one. */
const TIME_RANGE = { from: '2025-12-01', to: '2027-01-01' };
/** The portal date range the Viewer applies, inside the demo data. */
const VIEWER_RANGE = { from: '2026-03-01', to: '2026-05-31' };
const JSON_TITLE = 'Total amount, all periods';
const JSON_DESCRIPTION = 'Cash in and out across every source, built in the page builder.';

/** Widget indexes in the document, in the order the palette added them. */
const KPI = 0;
const LINE = 1;
const BAR = 2;
const TABLE = 3;

/** Where the palette places the four widgets, added in this order on a blank page (x, y, w, h). */
const PALETTE_LAYOUT = [
  { x: 0, y: 0, w: 3, h: 2 },
  { x: 3, y: 0, w: 6, h: 4 },
  { x: 0, y: 4, w: 6, h: 4 },
  { x: 6, y: 4, w: 6, h: 5 },
];

/** Where the widgets end up after the layout step (x, y, w, h). */
const FINAL_LAYOUT = [
  { x: 0, y: 0, w: 3, h: 4 },
  { x: 3, y: 0, w: 9, h: 4 },
  { x: 6, y: 4, w: 6, h: 4 },
  { x: 0, y: 4, w: 6, h: 5 },
];

/** SQL keywords the stored document must not contain (the document holds semantic queries only). */
const SQL_IN_DOCUMENT: readonly { name: string; pattern: RegExp }[] = [
  { name: 'SELECT', pattern: /\bselect\b/i },
  { name: 'FROM <table>', pattern: /\bfrom\s+"?\w+"?\s/i },
  { name: 'INSERT INTO', pattern: /\binsert\s+into\b/i },
  { name: 'JOIN', pattern: /\bjoin\b/i },
  { name: 'GROUP BY', pattern: /\bgroup\s+by\b/i },
  { name: 'a key named sql', pattern: /"sql"\s*:/i },
];

// ---------------------------------------------------------------------------------------------
// Evidence collected while the scenario runs and written at the end.
// ---------------------------------------------------------------------------------------------

interface ConfigView {
  key: string;
  draftVersion: number;
  publishedVersion: number | null;
  document: unknown;
}

interface MenuItemView {
  label: string;
  pageKey?: string;
  children?: MenuItemView[];
}

interface CapturedQuery {
  source: string;
  label: string;
  query: unknown;
  sql: string;
  rows: number;
}

interface HttpCheck {
  description: string;
  status: number;
  body: string;
}

interface Evidence {
  startedAt: string;
  steps: { title: string; screenshot: string; notes: string[] }[];
  layout: string[];
  document?: PageDocument;
  documentVersions?: { draft: number; published: number | null };
  sqlInDocument: string[];
  widgetQueries: CapturedQuery[];
  viewerQueries: CapturedQuery[];
  refusals: HttpCheck[];
  scan?: SqlScanResult;
  failures: string[];
}

const evidence: Evidence = {
  startedAt: new Date().toISOString(),
  steps: [],
  layout: [],
  sqlInDocument: [],
  widgetQueries: [],
  viewerQueries: [],
  refusals: [],
  failures: [],
};
/** Request bodies the portal sent to the semantic query API, keyed by canonical JSON. */
const issuedQueries = new Map<string, unknown>();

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

async function signInApi(api: APIRequestContext, origin: string, email: string): Promise<boolean> {
  const res = await api.post(`${origin}/api/v1/auth/sign-in`, {
    data: { email, password: TENANT_PASSWORD },
  });
  return res.ok();
}

async function signInBrowser(page: Page, email: string): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(email);
}

function withoutEarlierRuns(items: readonly MenuItemView[]): MenuItemView[] {
  return items
    .filter((item) => !item.pageKey?.startsWith(KEY_PREFIX))
    .map((item) =>
      item.children ? { ...item, children: withoutEarlierRuns(item.children) } : item,
    );
}

/** Removes the menu entries and pages earlier runs of this spec left behind. */
async function removeEarlierRuns(api: APIRequestContext): Promise<string[]> {
  const removed: string[] = [];
  const menuRes = await api.get(`${DEMO_ORIGIN}/api/v1/config/menus/${MENU_KEY}?state=draft`);
  if (menuRes.ok()) {
    const menu = (await menuRes.json()) as ConfigView;
    const document = menu.document as { kind: 'menu'; key: string; items: MenuItemView[] };
    const items = withoutEarlierRuns(document.items);
    if (JSON.stringify(items) !== JSON.stringify(document.items)) {
      const saved = await api.put(
        `${DEMO_ORIGIN}/api/v1/config/menus/${MENU_KEY}?version=${menu.draftVersion}`,
        { data: { ...document, items } },
      );
      expect(saved.ok(), await saved.text()).toBe(true);
      const published = await api.post(`${DEMO_ORIGIN}/api/v1/config/menus/${MENU_KEY}/publish`);
      expect(published.ok(), await published.text()).toBe(true);
      removed.push(`menu \`${MENU_KEY}\` entries of earlier runs`);
    }
  }
  const pagesRes = await api.get(`${DEMO_ORIGIN}/api/v1/config/pages`);
  expect(pagesRes.ok()).toBe(true);
  for (const page of (await pagesRes.json()) as ConfigView[]) {
    if (!page.key.startsWith(KEY_PREFIX)) continue;
    const deleted = await api.delete(`${DEMO_ORIGIN}/api/v1/config/pages/${page.key}`);
    expect(deleted.ok(), await deleted.text()).toBe(true);
    removed.push(`page \`${page.key}\``);
  }
  return removed;
}

/** Column and row step of the builder grid in pixels, read the way the canvas reads them. */
async function gridSteps(canvas: Locator): Promise<{ column: number; row: number }> {
  return canvas.evaluate((element) => {
    const style = window.getComputedStyle(element);
    const row = Number.parseFloat(style.getPropertyValue('--tessera-row'));
    const gap = Number.parseFloat(style.columnGap);
    const padding =
      (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
    const width = element.getBoundingClientRect().width - padding;
    const safeGap = Number.isFinite(gap) ? gap : 16;
    const rowHeight = Number.isFinite(row) && row > 0 ? row : 72;
    return { column: (width - safeGap * 11) / 12 + safeGap, row: rowHeight + safeGap };
  });
}

/** Drags from the centre of `from` by whole grid cells with the mouse (pointer events). */
async function dragBy(page: Page, from: Locator, dx: number, dy: number): Promise<void> {
  await from.scrollIntoViewIfNeeded();
  const box = await from.boundingBox();
  if (!box) throw new Error('nothing to drag');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 });
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

async function placementOf(
  widget: Locator,
): Promise<{ x: number; y: number; w: number; h: number }> {
  const read = async (name: string) => Number(await widget.getAttribute(`data-${name}`));
  return { x: await read('x'), y: await read('y'), w: await read('w'), h: await read('h') };
}

async function expectPlacement(
  widget: Locator,
  expected: Partial<{ x: number; y: number; w: number; h: number }>,
): Promise<void> {
  for (const [name, value] of Object.entries(expected))
    await expect(widget).toHaveAttribute(`data-${name}`, String(value));
}

function describePlacement(p: { x: number; y: number; w: number; h: number }): string {
  return `column ${p.x + 1}, row ${p.y + 1}, ${p.w} by ${p.h}`;
}

async function builderDocument(page: Page): Promise<PageDocument> {
  const text = (await page.getByTestId('builder-json-document').textContent()) ?? '{}';
  return JSON.parse(text) as PageDocument;
}

/** Sends a query again with `?explain=true` and returns the SQL the API compiled and ran. */
async function explain(
  api: APIRequestContext,
  source: string,
  label: string,
  query: unknown,
): Promise<CapturedQuery> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/semantic/query?explain=true`, { data: query });
  await expectStatus(res, [200]);
  const result = (await res.json()) as { sql: string; rows: unknown[] };
  expect(result.sql).toMatch(/\bselect\b/i);
  expect(result.sql, 'the compiled SQL carries no tenant predicate').not.toMatch(/tenant/i);
  return { source, label, query, sql: result.sql, rows: result.rows.length };
}

function describeQuery(body: unknown): string {
  const query = body as {
    metrics?: string[];
    dimensions?: string[];
    time?: { grain?: string; from?: string; to?: string };
    filters?: { ref?: string; dimension?: string; op?: string }[];
  };
  const parts = [
    (query.metrics ?? []).length > 0 ? `metrics ${(query.metrics ?? []).join(', ')}` : 'no metric',
  ];
  if ((query.dimensions ?? []).length > 0) parts.push(`by ${(query.dimensions ?? []).join(', ')}`);
  if (query.time?.grain) parts.push(`per ${query.time.grain}`);
  if (query.time?.from) parts.push(`${query.time.from} to ${query.time.to ?? ''}`);
  const filters = query.filters ?? [];
  if (filters.length > 0) parts.push(`${filters.length} filter${filters.length === 1 ? '' : 's'}`);
  return parts.join(', ');
}

// ---------------------------------------------------------------------------------------------
// The scenario.
// ---------------------------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('Spec 04 gate', () => {
  test.setTimeout(240_000);
  let admin: Page;
  let removedEarlier: string[] = [];

  test.beforeAll(async ({ browser, request }) => {
    test.skip(
      !(await signInApi(request, DEMO_ORIGIN, DEMO_ADMIN)),
      'tenant demo is not seeded: run pnpm demo:seed or pnpm gate:04',
    );
    removedEarlier = await removeEarlierRuns(request);
    mkdirSync(OUTPUT_DIR, { recursive: true });
    const context = await browser.newContext({ viewport: VIEWPORT });
    admin = await context.newPage();
    await signInBrowser(admin, DEMO_ADMIN);
  });

  test.afterEach(({ browserName }, testInfo) => {
    if (browserName && testInfo.status !== testInfo.expectedStatus)
      evidence.failures.push(`${testInfo.title}: ${testInfo.error?.message ?? 'failed'}`);
  });

  test.afterAll(async () => {
    await admin?.context().close();
    if (WRITE_EVIDENCE) writeEvidence(removedEarlier);
  });

  test('1. the administrator starts a page from a blank canvas', async () => {
    await admin.goto(`${DEMO_ORIGIN}/admin/pages`);
    await expect(admin.getByTestId('hydrated')).toBeAttached();
    await admin.getByTestId('pages-new-build').click();
    await expect(admin).toHaveURL(/\/admin\/pages\/new\/build$/);
    await admin.getByTestId('builder-new-key').fill(PAGE_KEY);
    await admin.getByTestId('builder-new-title').fill(PAGE_TITLE);
    await admin.getByTestId('builder-new-start').click();
    const canvas = admin.getByTestId('builder-canvas');
    await expect(canvas).toBeVisible();
    await expect(canvas.locator('[data-widget-type]')).toHaveCount(0);
    const palette = admin.getByTestId('builder-palette');
    for (const type of ['kpi_card', 'line_chart', 'bar_chart', 'table'])
      await expect(palette.getByTestId(`builder-palette-${type}`)).toBeVisible();
    const offered = await palette.locator('[data-testid^="builder-palette-"]').count();
    await recordStep(admin, '01-blank-canvas.png', 'A blank page in the builder', [
      `Signed in as ${DEMO_ADMIN} on ${DEMO_ORIGIN}; Pages → "New page from blank" with key \`${PAGE_KEY}\` and title "${PAGE_TITLE}".`,
      `The palette offers ${offered} widget types from the registry, each with its name and description; the 12-column canvas is empty.`,
    ]);
  });

  test('2. widgets from the palette get their queries from the catalog and their options from the form', async () => {
    const inspector = admin.getByTestId('builder-inspector');

    // KPI card: one metric.
    await admin.getByTestId('builder-palette-kpi_card').click();
    await expect(admin.getByTestId(`builder-widget-${KPI}`)).toHaveAttribute(
      'data-selected',
      'true',
    );
    await admin.getByTestId('builder-query-metric').selectOption('total_amount');
    await admin.getByTestId('builder-widget-title').fill('Total amount');
    await admin.getByTestId('builder-widget-title').press('Enter');
    await expect(
      admin.getByTestId(`builder-widget-${KPI}`).locator('.tessera-kpi__value'),
    ).toBeVisible();
    await recordStep(admin, '02-kpi-card.png', 'KPI card: total amount', [
      'Palette → KPI card; inspector → Metric `total_amount` (offered from `GET /semantic/catalog`); title "Total amount". The canvas renders the live value at once.',
    ]);

    // Line chart: total amount by month of the transaction date.
    await admin.getByTestId('builder-palette-line_chart').click();
    await expect(admin.getByTestId(`builder-widget-${LINE}`)).toHaveAttribute(
      'data-selected',
      'true',
    );
    await admin.getByTestId('builder-query-metric-total_amount').check();
    const timeOn = admin.getByTestId('builder-query-time-on');
    if (!(await timeOn.isChecked())) await timeOn.check();
    await admin.getByTestId('builder-query-time-field').selectOption('transaction.occurred_at');
    await admin.getByTestId('builder-query-time-grain').selectOption('month');
    await admin.getByTestId('builder-query-time-from').fill(TIME_RANGE.from);
    await admin.getByTestId('builder-query-time-from').press('Tab');
    await admin.getByTestId('builder-query-time-to').fill(TIME_RANGE.to);
    await admin.getByTestId('builder-query-time-to').press('Tab');
    await admin.getByTestId('builder-widget-title').fill('Total amount by month');
    await admin.getByTestId('builder-widget-title').press('Enter');
    await admin.getByTestId('builder-options-field-showDots').check();
    await admin.getByTestId('builder-options-field-showDots').press('Tab');
    await expect(inspector.getByTestId('builder-query-incomplete')).toHaveCount(0);
    await expect
      .poll(() =>
        admin.getByTestId(`builder-widget-${LINE}`).locator('.recharts-line-curve').count(),
      )
      .toBeGreaterThan(0);
    await recordStep(admin, '03-line-chart.png', 'Line chart: total amount by month', [
      `Palette → Line chart; Metrics \`total_amount\`; Time dimension \`transaction.occurred_at\`, grain month, ${TIME_RANGE.from} to ${TIME_RANGE.to}; option "show dots" ticked in the form generated from the widget's options schema.`,
    ]);

    // Bar chart: records by category, highest first, top 5.
    await admin.getByTestId('builder-palette-bar_chart').click();
    await expect(admin.getByTestId(`builder-widget-${BAR}`)).toHaveAttribute(
      'data-selected',
      'true',
    );
    await admin.getByTestId('builder-query-metric-record_count').check();
    await admin.getByTestId('builder-query-dimension').selectOption('transaction.category');
    await admin.getByTestId('builder-query-sort-add').click();
    await expect(admin.getByTestId('builder-query-sort-0-ref')).toHaveValue('record_count');
    await admin.getByTestId('builder-query-sort-0-dir').selectOption('desc');
    await admin.getByTestId('builder-query-limit').fill('5');
    await admin.getByTestId('builder-query-limit').press('Tab');
    await admin.getByTestId('builder-widget-title').fill('Records by category');
    await admin.getByTestId('builder-widget-title').press('Enter');
    await admin.getByTestId('builder-options-field-orientation').selectOption('horizontal');
    await admin.getByTestId('builder-options-field-orientation').press('Tab');
    await expect
      .poll(() =>
        admin.getByTestId(`builder-widget-${BAR}`).locator('.recharts-bar-rectangle').count(),
      )
      .toBeGreaterThan(0);
    const bars = await admin
      .getByTestId(`builder-widget-${BAR}`)
      .locator('.recharts-bar-rectangle')
      .count();
    expect(bars).toBeLessThanOrEqual(5);
    await recordStep(admin, '04-bar-chart.png', 'Bar chart: records by category, top 5', [
      `Palette → Bar chart; Metrics \`record_count\`; Group by \`transaction.category\`; sort \`record_count\` descending; limit 5; orientation horizontal from the options form. ${bars} bars on the canvas.`,
    ]);

    // Table: total amount by region, a dimension reached through a relation.
    await admin.getByTestId('builder-palette-table').click();
    await expect(admin.getByTestId(`builder-widget-${TABLE}`)).toHaveAttribute(
      'data-selected',
      'true',
    );
    await admin.getByTestId('builder-query-metric-total_amount').check();
    await admin.getByTestId('builder-query-dimension-party.region').check();
    await admin.getByTestId('builder-widget-title').fill('By region');
    await admin.getByTestId('builder-widget-title').press('Enter');
    await expect
      .poll(() => admin.getByTestId(`builder-widget-${TABLE}`).locator('tbody tr').count())
      .toBeGreaterThan(0);
    await recordStep(admin, '05-table.png', 'Table: total amount by region', [
      'Palette → Table; Metrics `total_amount`; Group by `party.region`, a field of the `party` the transaction references, offered by the catalog through the relation.',
    ]);
  });

  test('3. widgets are resized and moved with the pointer and the keyboard, with undo and redo', async () => {
    const canvas = admin.getByTestId('builder-canvas');
    const widget = (index: number) => admin.getByTestId(`builder-widget-${index}`);
    const steps = await gridSteps(canvas);
    const before = await Promise.all([KPI, LINE, BAR, TABLE].map((i) => placementOf(widget(i))));
    // First free cell at each type's default size (KPI 3x2, line and bar 6x4, table 6x5).
    expect(before).toEqual(PALETTE_LAYOUT);
    evidence.layout.push(
      `Placed by the palette (first free cell, default size): ${before.map(describePlacement).join('; ')}.`,
    );

    // Pointer: widen the line chart by three columns with its corner handle.
    const line = before[LINE] ?? { x: 0, y: 0, w: 6, h: 4 };
    await dragBy(admin, admin.getByTestId(`builder-widget-${LINE}-resize`), steps.column * 3, 0);
    await expectPlacement(widget(LINE), { x: line.x, y: line.y, w: line.w + 3, h: line.h });
    evidence.layout.push(
      `Pointer: dragged the line chart's corner three columns right → ${describePlacement(await placementOf(widget(LINE)))}.`,
    );

    // Keyboard: make the KPI card as tall as the line chart (shift and arrow keys).
    const kpi = before[KPI] ?? { x: 0, y: 0, w: 3, h: 2 };
    const handle = (index: number) => admin.getByTestId(`builder-widget-${index}-handle`);
    await handle(KPI).focus();
    const grow = line.h - kpi.h;
    for (let i = 0; i < grow; i += 1) await handle(KPI).press('Shift+ArrowDown');
    await expectPlacement(widget(KPI), { h: line.h });
    evidence.layout.push(
      `Keyboard: shift and arrow down ${grow} times on the KPI card's handle → ${describePlacement(await placementOf(widget(KPI)))}.`,
    );

    // Pointer: drag the table into the bar chart's cell; the bar chart is pushed down.
    const table = before[TABLE] ?? { x: 6, y: 4, w: 6, h: 5 };
    const bar = before[BAR] ?? { x: 0, y: 4, w: 6, h: 4 };
    const dx = bar.x - table.x;
    const dy = bar.y - table.y;
    await dragBy(admin, handle(TABLE), steps.column * dx, steps.row * dy);
    await expectPlacement(widget(TABLE), { x: bar.x, y: bar.y });
    await expectPlacement(widget(BAR), { x: bar.x, y: bar.y + table.h });
    const pushed = await placementOf(widget(BAR));
    await recordStep(admin, '06-layout-drag.png', 'Pointer drag moves a widget; others make room', [
      `Dragged the table by its handle ${dx} columns and ${dy} rows into the bar chart's cell; the table keeps the cell and the bar chart is pushed down to ${describePlacement(pushed)}.`,
    ]);
    evidence.layout.push(
      `Pointer: dragged the table onto the bar chart's cell → table ${describePlacement(await placementOf(widget(TABLE)))}; bar chart pushed down to ${describePlacement(pushed)}.`,
    );

    // Undo puts both back; redo repeats the drag.
    await admin.getByTestId('builder-undo').click();
    await expectPlacement(widget(TABLE), { x: table.x, y: table.y });
    await expectPlacement(widget(BAR), { x: bar.x, y: bar.y });
    await recordStep(admin, '07-layout-undo.png', 'Undo restores the layout before the drag', [
      `Undo: table back at ${describePlacement(table)}, bar chart back at ${describePlacement(bar)}; one drag is one undo step.`,
    ]);
    await admin.getByTestId('builder-redo').click();
    await expectPlacement(widget(TABLE), { x: bar.x, y: bar.y });
    await expectPlacement(widget(BAR), { x: bar.x, y: bar.y + table.h });
    evidence.layout.push('Undo restored both widgets; redo repeated the drag.');

    // Keyboard: move the bar chart into the free cell beside the table (arrow keys).
    const target = FINAL_LAYOUT[BAR] ?? { x: 6, y: 4 };
    await handle(BAR).focus();
    for (let i = pushed.x; i < target.x; i += 1) await handle(BAR).press('ArrowRight');
    for (let i = pushed.y; i > target.y; i -= 1) await handle(BAR).press('ArrowUp');
    for (const [index, expected] of FINAL_LAYOUT.entries())
      await expectPlacement(widget(index), expected);
    evidence.layout.push(
      `Keyboard: arrow right ${target.x - pushed.x} and arrow up ${pushed.y - target.y} times on the bar chart's handle → ${describePlacement(await placementOf(widget(BAR)))}.`,
      `Final layout: ${FINAL_LAYOUT.map(describePlacement).join('; ')} (KPI card, line chart, bar chart, table).`,
    );
    await admin.getByTestId('builder-page-settings').click();
    await recordStep(admin, '08-layout-final.png', 'Final layout', [
      `KPI card beside the widened line chart on the first band; table and bar chart side by side below: ${FINAL_LAYOUT.map(describePlacement).join('; ')}.`,
      'Every move and resize snapped to whole cells; nothing overflows the 12 columns.',
    ]);
  });

  test('4. page filters are added and the live preview re-queries with them', async () => {
    await admin.getByTestId('builder-page-settings').click();
    await expect(admin.getByTestId('builder-page-settings-panel')).toBeVisible();

    // A category filter.
    await admin.getByTestId('builder-page-filter-add').click();
    await admin.getByTestId('builder-page-filter-0-dimension').selectOption('transaction.category');
    await expect(admin.getByTestId('builder-page-filter-0-type')).toHaveValue('in');
    await expect(admin.getByTestId('builder-page-filter-0-label')).toHaveValue('Category');

    // A date-range filter on the transaction date, labelled Period.
    await admin.getByTestId('builder-page-filter-add').click();
    await admin
      .getByTestId('builder-page-filter-1-dimension')
      .selectOption('transaction.occurred_at');
    await expect(admin.getByTestId('builder-page-filter-1-type')).toHaveValue('date_range');
    await admin.getByTestId('builder-page-filter-1-label').fill('Period');
    await admin.getByTestId('builder-page-filter-1-label').press('Tab');
    await expect(admin.getByTestId('builder-page-filter-1-label')).toHaveValue('Period');

    // The live preview renders every widget without an error.
    const canvas = admin.getByTestId('builder-canvas');
    const preview = admin.getByTestId('builder-preview-filters');
    await expect(preview).toBeVisible();
    await expect(preview.getByRole('group', { name: 'Period', exact: true })).toBeVisible();
    await expect(canvas.locator('[data-widget-type="kpi_card"] .tessera-kpi__value')).toHaveText(
      /\d/,
    );
    await expect
      .poll(() => canvas.locator('[data-widget-type="line_chart"] .recharts-line-curve').count())
      .toBeGreaterThan(0);
    const bars = canvas.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle');
    await expect.poll(() => bars.count()).toBeGreaterThan(1);
    await expect
      .poll(() => canvas.locator('[data-widget-type="table"] tbody tr').count())
      .toBeGreaterThan(0);
    await expect(canvas.locator('[data-widget-state="placeholder"]')).toHaveCount(0);
    await expect(canvas.locator('[data-widget-state="error"]')).toHaveCount(0);
    const barsBefore = await bars.count();
    const totalBefore =
      (await canvas.locator('[data-widget-type="kpi_card"] .tessera-kpi__value').textContent()) ??
      '';
    await recordStep(admin, '09-filters-preview.png', 'Page filters and the live preview', [
      'Page settings → Add page filter twice: `transaction.category` as "Choose several values" (label Category) and `transaction.occurred_at` as "Date range" (label Period).',
      `The canvas above is the live preview through \`POST /semantic/query\`: KPI ${totalBefore}, a line by month, ${barsBefore} bars, the region table; no widget in a placeholder or error state.`,
    ]);

    // Try the category filter in the preview: every widget re-queries.
    const category = preview.getByLabel('Category');
    await expect.poll(() => category.locator('option:not([value=""])').count()).toBeGreaterThan(0);
    const choice =
      (await category.locator('option:not([value=""])').first().getAttribute('value')) ?? '';
    expect(choice).not.toBe('');
    await category.selectOption([choice]);
    await expect(bars).toHaveCount(1);
    await expect(
      canvas.locator('[data-widget-type="kpi_card"] .tessera-kpi__value'),
    ).not.toHaveText(totalBefore);
    await expect(canvas.locator('[data-widget-state="error"]')).toHaveCount(0);
    const totalFiltered =
      (await canvas.locator('[data-widget-type="kpi_card"] .tessera-kpi__value').textContent()) ??
      '';
    await recordStep(admin, '10-preview-filtered.png', 'The preview filtered by a category', [
      `Category = ${choice} in the preview's filter bar: KPI ${totalFiltered} (was ${totalBefore}), 1 bar (was ${barsBefore}). The preview filter is not part of the document.`,
    ]);
    await category.selectOption([]);
    await expect.poll(() => bars.count()).toBe(barsBefore);
  });

  test('5. the JSON view shows the same document and edits round-trip into the canvas', async () => {
    const before = await builderDocument(admin);
    await admin.getByTestId('builder-json-open').click();
    await expect(admin.getByTestId('builder-json-dialog')).toBeVisible();
    const text = admin.getByTestId('builder-json-text');
    const shown = JSON.parse(await text.inputValue()) as PageDocument;
    expect(shown).toEqual(before);

    const edited: PageDocument = {
      ...shown,
      description: JSON_DESCRIPTION,
      widgets: shown.widgets.map((w, i) =>
        i === KPI ? { ...w, options: { ...w.options, title: JSON_TITLE } } : w,
      ),
    };
    await text.fill(JSON.stringify(edited, null, 2));
    await recordStep(admin, '11-json-edit.png', 'The JSON view of the same document', [
      'Edit JSON shows the document the canvas holds (compared field by field). The KPI title and the page description are changed as text.',
    ]);
    await admin.getByTestId('builder-json-apply').click();
    await expect(admin.getByTestId('builder-json-dialog')).toHaveCount(0);
    await expect(admin.getByTestId('builder-notice')).toContainText('The JSON is on the canvas');
    const kpi = admin.getByTestId(`builder-widget-${KPI}`);
    await expect(kpi).toContainText(JSON_TITLE);
    await admin.getByTestId('builder-page-settings').click();
    await expect(admin.getByTestId('builder-page-description')).toHaveValue(JSON_DESCRIPTION);

    // The applied JSON is one undo step.
    await admin.getByTestId('builder-undo').click();
    await expect(kpi).not.toContainText(JSON_TITLE);
    await admin.getByTestId('builder-redo').click();
    await expect(kpi).toContainText(JSON_TITLE);
    await handleSelect(admin, KPI);
    await expect(admin.getByTestId('builder-widget-title')).toHaveValue(JSON_TITLE);
    await recordStep(admin, '12-json-applied.png', 'The edit is on the visual canvas', [
      `After "Apply to the canvas" the KPI card shows "${JSON_TITLE}" and its inspector title field holds it; page settings show the new description. Undo removed the edit in one step and redo brought it back.`,
    ]);
  });

  test('6. the page is saved, published and added to the menu', async () => {
    await admin.getByTestId('builder-save').click();
    await expect(admin.getByTestId('builder-notice')).toHaveText('Saved draft version 1.');
    await expect(admin.getByTestId('builder-dirty')).toHaveAttribute('data-dirty', 'false');
    await expect(admin).toHaveURL(new RegExp(`/admin/pages/${PAGE_KEY}/build$`));

    await admin.getByTestId('builder-publish').click();
    await expect(admin.getByTestId('builder-notice')).toContainText('Published version');
    const published = (await admin.getByTestId('builder-notice').textContent()) ?? '';
    await recordStep(admin, '13-published.png', 'Saved and published', [
      `Save → "Saved draft version 1."; the address became \`/admin/pages/${PAGE_KEY}/build\`. Publish → "${published.trim()}".`,
    ]);

    await admin.getByTestId('builder-menu-open').click();
    await expect(admin.getByTestId('builder-menu-dialog')).toBeVisible();
    await expect(admin.getByTestId('builder-menu-label')).toHaveValue(PAGE_TITLE);
    const position = admin.getByTestId('builder-menu-position');
    const afterFirst = position.locator('option[value="after:0"]');
    const placedAfter =
      (await afterFirst.count()) > 0 ? ((await afterFirst.textContent()) ?? '') : 'Last';
    if ((await afterFirst.count()) > 0) await position.selectOption('after:0');
    await recordStep(admin, '14-menu-dialog.png', 'Add the page to the menu', [
      `Label "${PAGE_TITLE}", position "${placedAfter.trim()}" in menu \`${MENU_KEY}\`.`,
    ]);
    await admin.getByTestId('builder-menu-confirm').click();
    await expect(admin.getByTestId('builder-notice')).toHaveText(
      'Added to the menu and published the menu.',
    );
  });

  test('7. the stored page document validates against pageSchema and holds no SQL', async () => {
    const res = await admin.request.get(`${DEMO_ORIGIN}/api/v1/config/pages/${PAGE_KEY}`);
    await expectStatus(res, [200]);
    const stored = (await res.json()) as ConfigView;
    const parsed = pageSchema.safeParse(stored.document);
    expect(parsed.success, JSON.stringify(parsed.error?.issues ?? [])).toBe(true);
    if (!parsed.success) return;
    const document = parsed.data;
    evidence.document = document;
    evidence.documentVersions = {
      draft: stored.draftVersion,
      published: stored.publishedVersion,
    };
    expect(stored.publishedVersion).toBe(stored.draftVersion);

    const text = JSON.stringify(stored.document, null, 2);
    evidence.sqlInDocument = SQL_IN_DOCUMENT.filter((s) => s.pattern.test(text)).map((s) => s.name);
    expect(evidence.sqlInDocument, 'SQL keywords in the stored page document').toEqual([]);

    expect(document.key).toBe(PAGE_KEY);
    expect(document.title).toBe(PAGE_TITLE);
    expect(document.description).toBe(JSON_DESCRIPTION);
    expect(document.widgets.map((w) => ({ x: w.x, y: w.y, w: w.w, h: w.h }))).toEqual(FINAL_LAYOUT);
    expect(document.widgets.map((w) => [w.type, w.query])).toEqual([
      ['kpi_card', { metrics: ['total_amount'], dimensions: [], filters: [] }],
      [
        'line_chart',
        {
          metrics: ['total_amount'],
          dimensions: [],
          filters: [],
          time: { field: 'transaction.occurred_at', grain: 'month', ...TIME_RANGE },
        },
      ],
      [
        'bar_chart',
        {
          metrics: ['record_count'],
          dimensions: ['transaction.category'],
          filters: [],
          orderBy: [{ ref: 'record_count', dir: 'desc' }],
          limit: 5,
        },
      ],
      ['table', { metrics: ['total_amount'], dimensions: ['party.region'], filters: [] }],
    ]);
    expect(document.widgets.map((w) => w.options)).toEqual([
      expect.objectContaining({ title: JSON_TITLE }),
      expect.objectContaining({ title: 'Total amount by month', showDots: true }),
      expect.objectContaining({ title: 'Records by category', orientation: 'horizontal' }),
      expect.objectContaining({ title: 'By region' }),
    ]);
    expect(document.filters).toEqual([
      { dimension: 'transaction.category', type: 'in', label: 'Category' },
      { dimension: 'transaction.occurred_at', type: 'date_range', label: 'Period' },
    ]);
    if (WRITE_EVIDENCE)
      writeFileSync(resolve(OUTPUT_DIR, 'page-document.json'), `${text}\n`, 'utf8');

    // The SQL the API compiles for each widget's stored query (the page filters are not applied).
    const labels = ['KPI card', 'Line chart', 'Bar chart', 'Table'];
    for (const [index, w] of document.widgets.entries())
      evidence.widgetQueries.push(
        await explain(
          admin.request,
          `widget ${index + 1}`,
          `${labels[index] ?? w.type} (\`${w.type}\`)`,
          w.query,
        ),
      );
  });

  test('8. the Viewer opens the page from the menu on demo.localhost and filters it', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: VIEWPORT, baseURL: DEMO_ORIGIN });
    const page = await context.newPage();
    page.on('request', (request) => {
      if (request.method() !== 'POST' || !request.url().includes('/api/v1/semantic/query')) return;
      const body: unknown = request.postDataJSON();
      issuedQueries.set(JSON.stringify(body), body);
    });
    await signInBrowser(page, DEMO_VIEWER);
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Main menu' });
    const entry = menu.locator(`a[href$="/${PAGE_KEY}"]`);
    await expect(entry).toHaveText(PAGE_TITLE);
    await entry.click();
    await expect(page).toHaveURL(new RegExp(`/${PAGE_KEY}$`));
    await expect(page.getByRole('heading', { level: 1, name: PAGE_TITLE })).toBeVisible();
    await expect(page.locator('.tessera-page__description')).toHaveText(JSON_DESCRIPTION);

    const kpi = page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value');
    await expect(kpi).toHaveText(/\d/);
    const line = page.locator('[data-widget-type="line_chart"]');
    await expect.poll(() => line.locator('.recharts-line-curve').count()).toBeGreaterThan(0);
    const bars = page.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle');
    await expect.poll(() => bars.count()).toBeGreaterThan(1);
    expect(await bars.count()).toBeLessThanOrEqual(5);
    const rows = page.locator('[data-widget-type="table"] tbody tr');
    await expect.poll(() => rows.count()).toBeGreaterThan(0);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    const totalBefore = (await kpi.textContent()) ?? '';
    const barsBefore = await bars.count();
    const rowsBefore = await rows.count();
    await recordStep(page, '15-viewer-page.png', 'The Viewer opens the page from the menu', [
      `Signed in as ${DEMO_VIEWER} on ${DEMO_ORIGIN}; menu entry "${PAGE_TITLE}" → \`/${PAGE_KEY}\`. KPI ${totalBefore}; line by month; ${barsBefore} bars; ${rowsBefore} region rows; no widget in an error state. The description set through the JSON view shows under the title.`,
    ]);

    await page.evaluate(() => {
      (window as unknown as { __gateMarker?: boolean }).__gateMarker = true;
    });
    const filters = page.getByTestId('page-filters');
    const category = filters.getByLabel('Category');
    await expect.poll(() => category.locator('option:not([value=""])').count()).toBeGreaterThan(0);
    const choice =
      (await category.locator('option:not([value=""])').first().getAttribute('value')) ?? '';
    expect(choice).not.toBe('');
    await category.selectOption([choice]);
    await expect(page).toHaveURL(new RegExp(`f\\.transaction\\.category=${choice}`));
    await expect(bars).toHaveCount(1);
    await expect(kpi).not.toHaveText(totalBefore);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    const totalCategory = (await kpi.textContent()) ?? '';
    await recordStep(page, '16-viewer-category.png', 'Category filter re-queries in place', [
      `Category = ${choice}: KPI ${totalCategory} (was ${totalBefore}), 1 bar (was ${barsBefore}), ${await rows.count()} region rows; URL carries \`f.transaction.category=${choice}\`.`,
    ]);

    const period = filters.getByRole('group', { name: 'Period', exact: true });
    await period.getByLabel('From').fill(VIEWER_RANGE.from);
    await period.getByLabel('To').fill(VIEWER_RANGE.to);
    await expect(page).toHaveURL(
      new RegExp(
        `d\\.transaction\\.occurred_at=${VIEWER_RANGE.from}(\\.\\.|%2E%2E)${VIEWER_RANGE.to}`,
      ),
    );
    await expect(kpi).not.toHaveText(totalCategory);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { __gateMarker?: boolean }).__gateMarker),
      'the page must not have reloaded',
    ).toBe(true);
    await recordStep(page, '17-viewer-period.png', 'Date range narrows every widget', [
      `Period ${VIEWER_RANGE.from} to ${VIEWER_RANGE.to} with the category kept: KPI ${await kpi.textContent()}; URL carries \`d.transaction.occurred_at=${VIEWER_RANGE.from}..${VIEWER_RANGE.to}\`; the window marker set before the first filter change survived, so no navigation happened.`,
    ]);

    for (const [n, body] of [...issuedQueries.values()].entries())
      evidence.viewerQueries.push(
        await explain(page.request, `portal request ${n + 1}`, describeQuery(body), body),
      );
    expect(evidence.viewerQueries.length).toBeGreaterThanOrEqual(4);
    await context.close();
  });

  test('9. the Viewer may not open the builder or change the page; tenant A cannot see it', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: VIEWPORT, baseURL: DEMO_ORIGIN });
    const page = await context.newPage();
    await signInBrowser(page, DEMO_VIEWER);
    const response = await page.goto(`/admin/pages/${PAGE_KEY}/build`);
    await expect(page.getByTestId('forbidden')).toContainText('pages.edit');
    await expect(page.getByTestId('builder')).toHaveCount(0);
    evidence.refusals.push({
      description: `Viewer opens \`/admin/pages/${PAGE_KEY}/build\` in the browser`,
      status: response?.status() ?? 0,
      body: ((await page.getByTestId('forbidden').textContent()) ?? '').trim(),
    });
    await recordStep(page, '18-viewer-refused.png', 'The Viewer is refused the builder', [
      `${DEMO_VIEWER} opening \`/admin/pages/${PAGE_KEY}/build\` gets the standard refusal naming \`pages.edit\`.`,
    ]);

    const current = await page.request.get(`/api/v1/config/pages/${PAGE_KEY}?state=draft`);
    const draft = current.ok() ? ((await current.json()) as ConfigView) : null;
    const checks: { description: string; request: () => Promise<APIResponse> }[] = [
      {
        description: `Viewer: PUT /config/pages/${PAGE_KEY} (save a draft)`,
        request: () =>
          page.request.put(`/api/v1/config/pages/${PAGE_KEY}?version=${draft?.draftVersion ?? 1}`, {
            data: evidence.document ?? {},
          }),
      },
      {
        description: `Viewer: POST /config/pages/${PAGE_KEY}/publish`,
        request: () => page.request.post(`/api/v1/config/pages/${PAGE_KEY}/publish`),
      },
      {
        description: `Viewer: DELETE /config/pages/${PAGE_KEY}`,
        request: () => page.request.delete(`/api/v1/config/pages/${PAGE_KEY}`),
      },
    ];
    for (const check of checks) {
      const res = await check.request();
      const body = await res.text();
      evidence.refusals.push({ description: check.description, status: res.status(), body });
      expect(res.status(), check.description).toBe(403);
    }
    await context.close();

    const other = await browser.newContext({ baseURL: TENANT_A_ORIGIN });
    try {
      expect(await signInApi(other.request, TENANT_A_ORIGIN, ADMIN_A)).toBe(true);
      const res = await other.request.get(`/api/v1/config/pages/${PAGE_KEY}`);
      const body = await res.text();
      evidence.refusals.push({
        description: `Tenant A's administrator: GET /config/pages/${PAGE_KEY}`,
        status: res.status(),
        body,
      });
      expect(res.status()).toBe(404);
    } finally {
      await other.close();
    }
  });

  test('10. the builder and the rest of the UI source tree contain no SQL (R4.13)', () => {
    const scan = scanForSql(ROOT);
    evidence.scan = scan;
    expect(scan.files.some((f) => f.includes('components/admin/builder/'))).toBe(true);
    expect(scan.matches, JSON.stringify(scan.matches, null, 2)).toEqual([]);
  });
});

async function handleSelect(page: Page, index: number): Promise<void> {
  await page.getByTestId(`builder-widget-${index}-handle`).click();
  await expect(page.getByTestId(`builder-widget-${index}`)).toHaveAttribute(
    'data-selected',
    'true',
  );
}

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

function queryBlock(q: CapturedQuery, index: number): string {
  return `### ${index + 1}. ${q.source}: ${q.label} (${q.rows} row${q.rows === 1 ? '' : 's'})

Request body:

\`\`\`json
${JSON.stringify(q.query, null, 2)}
\`\`\`

SQL the API ran (\`?explain=true\`):

\`\`\`sql
${q.sql}
\`\`\`
`;
}

function writeEvidence(removedEarlier: readonly string[]): void {
  const date = evidence.startedAt.slice(0, 10);
  const passed = evidence.failures.length === 0;
  const doc = evidence.document;
  const readme = `# Spec 04 gate evidence

Produced by \`pnpm gate:04\` (\`e2e/gate-04.spec.ts\`) on ${date} at ${evidence.startedAt}.

| | |
| --- | --- |
| Result | ${passed ? 'every step passed' : `FAILED: ${evidence.failures.join('; ')}`} |
| Commit | \`${gitHead()}\` (checkout at run time) |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright; tenant \`demo\` from \`pnpm demo:seed\`; Chromium ${VIEWPORT.width}x${VIEWPORT.height} |
| Hosts | demo \`${DEMO_ORIGIN}\`, tenant A \`${TENANT_A_ORIGIN}\` |
| Page | \`${PAGE_KEY}\` "${PAGE_TITLE}"${evidence.documentVersions ? `, draft version ${evidence.documentVersions.draft}, published version ${evidence.documentVersions.published ?? 'none'}` : ''} |
| Scenario | docs/specs/04-dashboard-builder.md, section 2 |
| Earlier runs removed first | ${removedEarlier.length > 0 ? removedEarlier.join(', ') : 'none'} |

The administrator built the page in the visual builder only: the palette, pointer drags, the keyboard, the inspector's query builder and options form, and page settings. The JSON view was opened once to show that it holds the same document and that an edit there round-trips into the canvas (step 5); everything the gate asks for was done before it.

## Steps

${evidence.steps
  .map(
    (step, index) =>
      `${index + 1}. **${step.title}** ([${step.screenshot}](./${step.screenshot}))\n${step.notes.map((n) => `   - ${n}`).join('\n')}`,
  )
  .join('\n')}

## Layout changes

${evidence.layout.map((l) => `- ${l}`).join('\n')}

Positions are read from the canvas cells' \`data-x\`, \`data-y\`, \`data-w\` and \`data-h\` after each action and compared with the expected cells; the stored document carries the same placements.

## Stored page document

[page-document.json](./page-document.json) is the published document as \`GET /api/v1/config/pages/${PAGE_KEY}\` returned it.

- \`pageSchema.safeParse\` (from \`@tessera/schemas\`): ${doc ? 'passed' : 'did not run'}.
- SQL keywords searched for in the document (${SQL_IN_DOCUMENT.map((s) => s.name).join(', ')}): ${evidence.sqlInDocument.length === 0 ? 'none found' : `FOUND ${evidence.sqlInDocument.join(', ')}`}.
${
  doc
    ? `- Widgets: ${doc.widgets.map((w) => `\`${w.type}\` at ${describePlacement(w)} (${describeQuery(w.query)})`).join('; ')}.
- Page filters: ${doc.filters.map((f) => `\`${f.dimension}\` ${f.type} "${f.label}"`).join('; ')}.`
    : ''
}

## Refusals and isolation

| Check | Status | Response |
| --- | --- | --- |
${evidence.refusals.map((c) => `| ${c.description} | ${c.status} | \`${c.body.replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 160)}\` |`).join('\n')}

## Semantic queries

The SQL the API compiled for each widget's stored query, and for every query the portal sent while the Viewer filtered the page, is in [query-log.md](./query-log.md), together with the SQL scan of the UI source tree.

## Decisions a reviewer should know

- The gate names the page \`cash_overview\`; each run uses \`cash_overview_<run>\` so the gate can run again on the same database without colliding with an earlier run, whose page and menu entry it removes first.
- The page filters were added in page settings; trying the category filter in the builder's preview does not change the document.
- The line chart is given the demo documents' time range (${TIME_RANGE.from} to ${TIME_RANGE.to}) so it covers the seeded data whatever the date of the run.

A person reviews this folder and ticks **Gate 4 passed** in \`PROGRESS.md\`; the test never does.
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'README.md'), readme);

  const scan = evidence.scan;
  const queryLog = `# Spec 04 gate: query log

Page \`${PAGE_KEY}\` on tenant \`demo\`, ${evidence.startedAt}.

## Isolation

The SQL below names no tenant: it has no \`tenant_id\` predicate and no tenant parameter. Isolation comes from the row-level security policies on every tenant-scoped table, applied because the API runs each query inside \`tenantScope()\`.

## Each widget's stored query

Each widget's \`query\` from the stored document, sent by the administrator to \`POST /api/v1/semantic/query?explain=true\`.

${evidence.widgetQueries.map(queryBlock).join('\n')}
## What the portal sent while the Viewer filtered

Every distinct \`POST /api/v1/semantic/query\` body the portal sent for \`${DEMO_VIEWER}\` (widgets with the page filters merged in, and the filter bar's choices), captured with \`page.on('request')\` and sent again as the Viewer with \`?explain=true\`.

${evidence.viewerQueries.map(queryBlock).join('\n')}
## No SQL in the builder or any widget code

\`e2e/gate-01.no-sql.ts\` scanned ${scan ? scan.filesScanned : 0} source files under ${scan ? scan.roots.map((r) => `\`${r}\``).join(', ') : 'nothing'} (tests and comments excluded), the builder (\`apps/web/components/admin/builder/\`, \`apps/web/lib/admin/builder*.ts\`) included, for \`SELECT\`, \`FROM <table>\`, \`INSERT INTO\` and \`JOIN\`.

Matches: ${scan && scan.matches.length === 0 ? 'none' : scan ? scan.matches.map((m) => `\`${m.file}:${m.line}\` (${m.keyword})`).join(', ') : 'scan did not run'}.

<details>
<summary>Files scanned</summary>

${scan ? scan.files.map((f) => `- \`${f}\``).join('\n') : ''}

</details>
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'query-log.md'), queryLog);
}
