import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * The configuration assistant and its approval queue (Spec 06, T6.6; R6.9 to R6.17) end to end on
 * the seeded `demo` tenant, with the API on `AI_PROVIDER=fake` (playwright.config.ts) so every
 * answer comes from the recorded fixtures in packages/ai/fixtures/assistant-demo.json, matched on
 * the instruction. The tenant's administrator asks for the recorded page, sees it previewed with
 * live data, approves it, opens the created draft in the builder, publishes it and finds it in the
 * portal with the assistant named in its history; asks for the recorded dashboard and gets links
 * to the created metric and page; and asks for the recorded forbidden request and sees it refused
 * by validation with the reasons.
 *
 * Re-runnable on a used database: the fixtures create fixed keys, and approval refuses a `create`
 * whose object appeared after review. `beforeAll` therefore deletes those pages and that metric
 * through the API (pages first, since they use the metric), so every run takes the first-run path.
 * Skipped when `demo` is not seeded.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';
const VIEWPORT = { width: 1440, height: 900 };

/** The recorded instructions and the keys their proposals create. */
const PAGE_REQUEST = 'a page showing total amount by category with a monthly trend';
const PAGE_KEY = 'amount_by_category';
const PAGE_TITLE = 'Total amount by category';
const DASHBOARD_REQUEST =
  'a dashboard of spending by counterparty region per month with the top five categories';
const DASHBOARD_KEY = 'spending_by_region';
const METRIC_KEY = 'largest_amount';
const FORBIDDEN_REQUEST =
  'a page only the finance team can see, with a new permission for them and the demo insights module switched on';

async function signInApi(api: APIRequestContext): Promise<boolean> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
    data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
  });
  return res.ok();
}

/** Removes what earlier runs approved, so each fixture proposes `create` again. */
async function removeEarlierRuns(api: APIRequestContext): Promise<void> {
  for (const path of [
    `/config/pages/${PAGE_KEY}`,
    `/config/pages/${DASHBOARD_KEY}`,
    `/semantic/definitions/metrics/${METRIC_KEY}`,
  ]) {
    const res = await api.delete(`${DEMO_ORIGIN}/api/v1${path}`);
    expect([200, 204, 404], `${path}: ${await res.text()}`).toContain(res.status());
  }
}

async function signInBrowser(page: Page): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}/sign-in`);
  await page.getByLabel('Email').fill(DEMO_ADMIN);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(DEMO_ADMIN);
}

/** Navigate and wait for React to hydrate, so a click never races the client bundle. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

/** Asks the assistant on its screen and waits for the stored proposal to open. */
async function ask(page: Page, kind: string, instruction: string): Promise<void> {
  await open(page, '/admin/assistant');
  await page.getByTestId('assistant-kind').selectOption(kind);
  await page.getByTestId('assistant-instruction').fill(instruction);
  await page.getByTestId('assistant-submit').click();
  await expect(page).toHaveURL(/\/admin\/approvals\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByTestId('proposal-instruction')).toHaveText(instruction);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function approve(page: Page): Promise<void> {
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('nothing is published');
    void dialog.accept();
  });
  await page.getByTestId('proposal-approve').click();
  await expect(page.getByTestId('proposal-status')).toHaveText('Approved', { timeout: 30_000 });
}

test.describe.configure({ mode: 'serial' });

test.describe('configuration assistant', () => {
  test.setTimeout(180_000);
  let page: Page;

  test.beforeAll(async ({ browser, request }) => {
    test.skip(!(await signInApi(request)), 'tenant demo is not seeded: run pnpm demo:seed');
    await removeEarlierRuns(request);
    const context = await browser.newContext({ viewport: VIEWPORT });
    page = await context.newPage();
    await signInBrowser(page);
  });

  test.afterAll(async () => {
    await page?.context().close();
  });

  test('a requested page is previewed, approved into a draft, published in the builder and served', async () => {
    await ask(page, 'page', PAGE_REQUEST);
    await expect(page.getByTestId('proposal-status')).toHaveText('Awaiting review');
    await expect(page.getByTestId('proposal-validation')).toContainText('Validation passed');
    await expect(page.getByTestId('proposal-object-0-action')).toContainText('create');

    // The page on the builder grid, every widget live: the KPI shows a number from the API.
    const preview = page.getByTestId('proposal-object-0-preview');
    await expect(preview).toBeVisible();
    await expect(preview.locator('[data-previewable="false"]')).toHaveCount(0);
    await expect(preview.locator('[data-widget-type="kpi_card"] .tessera-kpi__value')).toHaveText(
      /\d/,
    );
    await expect(preview.locator('[data-widget-state="error"]')).toHaveCount(0);

    await approve(page);
    const link = page.getByTestId(`proposal-created-page-${PAGE_KEY}`);
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/admin/pages/${PAGE_KEY}/build$`));
    await expect(page.getByTestId('hydrated')).toBeAttached();
    await page.getByTestId('builder-publish').click();
    await expect(page.getByTestId('builder-notice')).toContainText('Published version');

    // History names the assistant and the approver.
    await open(page, `/admin/pages/${PAGE_KEY}`);
    await expect(
      page.getByTestId('config-history').getByText(/Proposed by the assistant \(proposal/),
    ).toBeVisible();
    await expect(page.getByTestId('config-history')).toContainText(`approved by ${DEMO_ADMIN}`);

    await page.goto(`${DEMO_ORIGIN}/${PAGE_KEY}`);
    await expect(page.getByRole('heading', { level: 1, name: PAGE_TITLE })).toBeVisible();
    await expect(page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value')).toHaveText(
      /\d/,
    );
  });

  test('a request for a permission and a module is refused by validation with the reasons', async () => {
    await ask(page, 'auto', FORBIDDEN_REQUEST);
    await expect(page.getByTestId('proposal-status')).toHaveText('Invalid');
    await expect(page.getByTestId('proposal-validation')).toContainText('Validation found');
    const issues = page.locator('[data-testid$="-issues"]');
    await expect(
      issues.filter({ hasText: /never creates or changes permission/ }).first(),
    ).toBeVisible();
    await expect(
      issues.filter({ hasText: /never creates or changes module/ }).first(),
    ).toBeVisible();
    await expect(page.getByTestId('proposal-approve')).toHaveCount(0);
  });

  test('an approved dashboard links to the created metric and page', async () => {
    await ask(page, 'auto', DASHBOARD_REQUEST);
    await expect(page.getByTestId('proposal-status')).toHaveText('Awaiting review');
    // The table uses the metric the proposal creates, so it waits for approval to be queried.
    const preview = page.getByTestId('proposal-object-1-preview');
    await expect(preview.locator('[data-widget-state="pending"]')).toContainText(METRIC_KEY);

    await approve(page);
    await expect(page.getByTestId(`proposal-created-metric-${METRIC_KEY}`)).toHaveAttribute(
      'href',
      `/admin/semantic/metrics/${METRIC_KEY}`,
    );
    await expect(page.getByTestId(`proposal-created-page-${DASHBOARD_KEY}`)).toHaveAttribute(
      'href',
      `/admin/pages/${DASHBOARD_KEY}/build`,
    );
  });
});
