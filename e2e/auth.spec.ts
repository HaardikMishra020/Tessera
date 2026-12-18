import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';

async function signIn(page: Page, slug: string, email: string): Promise<void> {
  await page.goto(`http://${slug}.localhost:3000/`);
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(email);
}

test('tenant A admin signs in on tenant-a host', async ({ page }) => {
  await signIn(page, 'tenant-a', 'admin@tenant-a.local');
  await expect(page.getByRole('heading', { name: 'Tenant A' })).toBeVisible();
  await expect(page.getByText('users.manage')).toBeVisible();
});

test('tenant B viewer signs in on tenant-b host and sees only viewer permissions', async ({
  page,
}) => {
  await signIn(page, 'tenant-b', 'viewer@tenant-b.local');
  await expect(page.getByRole('heading', { name: 'Tenant B' })).toBeVisible();
  await expect(page.getByText('pages.view, semantic.query')).toBeVisible();
});

test('a tenant A user cannot sign in on tenant B host', async ({ page }) => {
  await page.goto('http://tenant-b.localhost:3000/sign-in');
  await page.getByLabel('Email').fill('admin@tenant-a.local');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid email or password')).toBeVisible();
});

test('a session from tenant A is not sent to tenant B', async ({ page }) => {
  await signIn(page, 'tenant-a', 'admin@tenant-a.local');
  await page.goto('http://tenant-b.localhost:3000/');
  await expect(page).toHaveURL(/tenant-b\.localhost:3000\/sign-in$/);
});

test('sign-out revokes the session', async ({ page }) => {
  await signIn(page, 'tenant-a', 'viewer@tenant-a.local');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto('http://tenant-a.localhost:3000/');
  await expect(page).toHaveURL(/\/sign-in$/);
});

test('platform administrator signs in on the platform host and acts on a tenant', async ({
  page,
}) => {
  await page.goto('http://admin.localhost:3000/');
  await page
    .getByLabel('Email')
    .fill(process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local');
  await page
    .getByLabel('Password')
    .fill(process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText('admin@tessera.local');
  await page.getByLabel('Tenant to act on').selectOption('tenant-b');
  await page.getByRole('button', { name: 'Act as tenant' }).click();
  await expect(page.getByTestId('acting-tenant')).toContainText('Tenant B (tenant-b)');
});
