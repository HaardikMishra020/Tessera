import { expect, test, type Page } from '@playwright/test';

/**
 * Sign-out in every session state (fix of 2026-12-19): a platform administrator who creates a tenant
 * without choosing one to act on can still sign out. Before the fix the API answered 403 "Choose a
 * tenant to act on first", the button went on as if it had worked and the person stayed signed in.
 * The slug carries a per-run suffix so runs never collide.
 */
const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ADMIN = `http://admin.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local';
const ADMIN_PASSWORD = process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password';
const slug = `out-${Date.now().toString(36)}`;

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${ADMIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

test('a platform administrator signs out after creating a tenant without acting on one', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await open(page, '/');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('tenant-list')).toBeVisible();

  const form = page.getByTestId('create-tenant-form');
  await form.getByLabel(/^Slug/).fill(slug);
  await form.getByLabel('Name', { exact: true }).fill(`Sign-out ${slug}`);
  await form.getByLabel('First administrator email').fill(`admin@${slug}.local`);
  await form.getByLabel(/First administrator password/).fill('sign-out-password');
  await form.getByRole('button', { name: 'Create tenant' }).click();
  await expect(page.getByTestId('create-tenant-status')).toContainText(`(${slug})`);

  const signOut = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/sign-out'));
  await page.getByRole('button', { name: 'Sign out' }).click();
  expect((await signOut).status()).toBe(201);
  await expect(page.getByTestId('sign-out-error')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

  // The session really ended: a fresh load shows the sign-in form and the API refuses the cookie.
  await open(page, '/');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect((await page.request.get(`${ADMIN}/api/v1/auth/platform/me`)).status()).toBe(401);
});
