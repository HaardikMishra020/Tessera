import { expect, test } from '@playwright/test';

test('an unknown tenant host renders the 404 page', async ({ page }) => {
  const response = await page.goto('http://nobody.localhost:3000/');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
});

test('a bare host without a tenant label renders the 404 page', async ({ page }) => {
  const response = await page.goto('http://localhost:3000/');
  expect(response?.status()).toBe(404);
});
