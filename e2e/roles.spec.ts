import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from '@playwright/test';

/**
 * Roles screens (Spec 05, T5.2, R5.6, R5.7). As the tenant-a administrator: create a role
 * `Analyst <suffix>` with only page viewing and semantic querying, create a user holding it, then
 * sign in as that user, who sees a published portal page but is refused an admin screen the role
 * does not open. System roles are read-only. Names carry a per-run suffix, so the suite re-runs on
 * a used database.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const ADMIN = 'admin@tenant-a.local';
const suffix = Date.now().toString(36);
const ROLE = `Analyst ${suffix}`;
const USER = `analyst-${suffix}@tenant-a.local`;
const USER_PASSWORD = `analyst-${suffix}-password`;
const PAGE_KEY = 'roles_overview';
const PAGE_TITLE = 'Roles overview';

async function expectStatus(res: APIResponse, allowed: number[]): Promise<void> {
  if (!allowed.includes(res.status())) {
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
  }
}

async function signInApi(api: APIRequestContext, email: string, password: string): Promise<void> {
  await expectStatus(
    await api.post('/api/v1/auth/sign-in', { data: { email, password } }),
    [200, 201],
  );
}

/** Navigate and wait for React to hydrate, so typing never races a controlled input. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

test.use({ baseURL: ORIGIN });
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ playwright }) => {
  // A published page that needs only pages.view, for the new user to open.
  const api = await playwright.request.newContext({ baseURL: ORIGIN });
  try {
    await signInApi(api, ADMIN, PASSWORD);
    await expectStatus(
      await api.put(`/api/v1/config/pages/${PAGE_KEY}`, {
        data: {
          kind: 'page',
          key: PAGE_KEY,
          title: PAGE_TITLE,
          permission: 'pages.view',
          widgets: [
            { type: 'text_block', x: 0, y: 0, w: 12, h: 2, options: { text: 'Visible to roles.' } },
          ],
        },
      }),
      [200],
    );
    // 409 means the draft is already the published version (a re-run).
    await expectStatus(await api.post(`/api/v1/config/pages/${PAGE_KEY}/publish`), [200, 409]);
  } finally {
    await api.dispose();
  }
});

test('administrator creates a custom role and a user holding it', async ({ page }) => {
  await signInApi(page.request, ADMIN, PASSWORD);

  await open(page, '/admin/roles');
  await expect(page.getByTestId('roles-table')).toBeVisible();
  await page.getByRole('link', { name: 'Create a role' }).click();
  await expect(page).toHaveURL(/\/admin\/roles\/new$/);
  await expect(page.getByTestId('hydrated')).toBeAttached();

  const editor = page.getByTestId('role-editor');
  await editor.getByLabel('Name').fill(ROLE);
  await expect(editor.getByTestId('permission-group-core')).toBeVisible();
  await editor.getByRole('checkbox', { name: 'pages.view', exact: true }).check();
  await editor.getByRole('checkbox', { name: 'semantic.query', exact: true }).check();
  await editor.getByRole('button', { name: 'Create role' }).click();

  await expect(page).toHaveURL(/\/admin\/roles$/);
  const row = page.getByTestId(`role-row-${ROLE}`);
  await expect(row).toBeVisible();
  await expect(row.locator('td').nth(1)).toHaveText('2');
  await expect(row.locator('td').nth(2)).toHaveText('0');

  await open(page, '/admin/users');
  const form = page.getByTestId('create-user-form');
  await form.getByLabel('Email').fill(USER);
  await form.getByLabel(/^Password/).fill(USER_PASSWORD);
  await form.getByLabel(ROLE, { exact: true }).check();
  await form.getByRole('button', { name: 'Create user' }).click();
  await expect(page.getByTestId('create-user-status')).toContainText(`Created ${USER}`);

  // The role now has a holder, so it cannot be deleted.
  await open(page, '/admin/roles');
  await page.getByTestId(`role-row-${ROLE}`).getByRole('link', { name: ROLE }).click();
  await expect(page.getByTestId('hydrated')).toBeAttached();
  await expect(page.getByRole('button', { name: 'Delete role' })).toBeDisabled();
  await expect(page.getByTestId('delete-role-reason')).toContainText('Held by 1 user');
});

test('the new user sees the portal page but is refused an admin screen', async ({ page }) => {
  await signInApi(page.request, USER, USER_PASSWORD);

  await page.goto(`/${PAGE_KEY}`);
  await expect(page.getByRole('heading', { name: PAGE_TITLE })).toBeVisible();
  await expect(page.getByText('Visible to roles.')).toBeVisible();

  await page.goto('/admin/users');
  await expect(page.getByTestId('forbidden')).toBeVisible();
  await page.goto('/admin/roles');
  await expect(page.getByTestId('forbidden')).toContainText('roles.manage');
  await expect(page.getByRole('navigation', { name: 'Admin sections' })).not.toContainText('Roles');
});

test('a system role is read-only', async ({ page }) => {
  await signInApi(page.request, ADMIN, PASSWORD);
  await open(page, '/admin/roles');
  const row = page.getByTestId('role-row-Viewer');
  await expect(row).toContainText('System');
  await row.getByRole('link', { name: 'Viewer' }).click();
  await expect(page.getByTestId('hydrated')).toBeAttached();

  await expect(page.getByTestId('role-read-only')).toBeVisible();
  const editor = page.getByTestId('role-editor');
  await expect(editor.getByRole('checkbox', { name: 'pages.view', exact: true })).toBeDisabled();
  await expect(editor.getByRole('button', { name: /Save role|Create role/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete role' })).toBeDisabled();
  await expect(page.getByTestId('delete-role-reason')).toContainText('read-only');
});
