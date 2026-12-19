import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Admin console walkthrough (Spec 01, T1.15, R1.36) that the gate reuses: a platform administrator
 * signs in on the platform host, creates (or reuses) tenant-c, acts on it, creates an entity type
 * from the transaction archetype, uploads the 500-row fixture, saves and previews a mapping,
 * defines a metric and a dimension, creates and publishes a page and a menu, creates a user, and
 * reads it all back in the audit log. Keys carry a per-run suffix so repeated runs do not collide.
 */
const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ADMIN = `http://admin.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local';
const ADMIN_PASSWORD = process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password';
const TENANT = 'tenant-c';
const suffix = Date.now().toString(36);
const typeKey = `activity_${suffix}`;
const metricKey = `total_amount_${suffix}`;
const dimensionKey = `${typeKey}.category`;
const pageKey = `overview_${suffix}`;
const menuKey = `main_${suffix}`;
const userEmail = `editor-${suffix}@tenant-c.local`;
const fixture = resolve(import.meta.dirname, '../fixtures/transactions-500.csv');

/** Navigate and wait for React to hydrate, so typing never races a controlled input. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${ADMIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function fillJson(page: Page, testId: string, document: unknown): Promise<void> {
  await page.getByTestId(testId).fill(JSON.stringify(document, null, 2));
}

async function ensureArchetypeType(page: Page, archetype: string): Promise<void> {
  await open(page, '/admin/entity-types');
  await expect(page.getByTestId('entity-type-list')).toBeVisible();
  if ((await page.getByTestId(`entity-type-${archetype}`).count()) > 0) return;
  await open(page, '/admin/entity-types/new');
  // Choosing an archetype fills the empty key, name and fields from it (Spec 09, R9.7).
  await page.getByTestId('entity-type-archetype').selectOption(archetype);
  await expect(page.getByTestId('entity-type-key')).toHaveValue(archetype);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/entity-types/${archetype}$`));
}

test.describe.serial('admin console walkthrough', () => {
  test.setTimeout(120_000);
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
  });
  test.afterAll(async () => {
    await page.close();
  });

  test('platform administrator signs in and creates or reuses tenant-c, then acts on it', async () => {
    await open(page, '/');
    await page.getByLabel('Email').fill(ADMIN_EMAIL);
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('signed-in-as')).toContainText(ADMIN_EMAIL);
    await expect(page.getByTestId('tenant-list')).toBeVisible();

    if ((await page.getByTestId(`tenant-${TENANT}`).count()) === 0) {
      const form = page.getByTestId('create-tenant-form');
      await form.getByLabel(/^Slug/).fill(TENANT);
      await form.getByLabel('Name', { exact: true }).fill('Tenant C');
      await form.getByLabel('First administrator email').fill('admin@tenant-c.local');
      await form.getByLabel(/First administrator password/).fill('tenant-c-password');
      await form.getByRole('button', { name: 'Create tenant' }).click();
      await expect(page.getByTestId('create-tenant-status')).toContainText('Created Tenant C');
    }
    await expect(page.getByTestId(`tenant-${TENANT}`)).toBeVisible();

    await page.getByLabel('Tenant to act on').selectOption(TENANT);
    await page.getByRole('button', { name: 'Act as tenant' }).click();
    await expect(page.getByTestId('acting-tenant')).toContainText(`(${TENANT})`);
  });

  test('creates an entity type from the transaction archetype', async () => {
    // The archetype references party and item; those types must exist first.
    await ensureArchetypeType(page, 'party');
    await ensureArchetypeType(page, 'item');
    await open(page, '/admin/entity-types/new');
    await page.getByTestId('entity-type-archetype').selectOption('transaction');
    await page.getByTestId('entity-type-key').fill(typeKey);
    await page.getByTestId('entity-type-name').fill(`Activity ${suffix}`);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/entity-types/${typeKey}$`));
    await page.getByTestId('entity-type-editor-tab-json').click();
    await expect(page.getByTestId('entity-type-editor-text')).toHaveValue(/"occurred_at"/);
  });

  test('uploads the fixture, previews and saves a mapping, and queues a replay', async () => {
    test.skip(!existsSync(fixture), 'fixtures/transactions-500.csv is missing');
    await open(page, `/admin/uploads/${typeKey}`);
    await page.getByLabel('CSV or XLSX file').setInputFiles(fixture);
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByTestId('upload-status')).toContainText('Uploaded');
    await expect(page.getByTestId('upload-run').first()).toBeVisible();

    // The column table opens by default (R2.17); the JSON view edits the same document.
    await page.getByTestId('mapping-view-json').click();
    await fillJson(page, 'mapping-text', {
      kind: 'mapping',
      entityType: typeKey,
      skipRows: 0,
      columns: [
        { source: 'Reference', target: 'reference', transforms: [{ op: 'trim' }] },
        {
          source: 'Date',
          target: 'occurred_at',
          transforms: [{ op: 'parse_date', format: 'dd/MM/yyyy' }],
        },
        { source: 'Amount', target: 'amount', transforms: [{ op: 'parse_number', decimal: '.' }] },
        { source: 'Category', target: 'category', transforms: [{ op: 'trim' }, { op: 'lower' }] },
      ],
      locale: {
        decimal: '.',
        dateFormat: 'dd/MM/yyyy',
        timezone: 'Europe/London',
        currency: 'GBP',
      },
    });
    await page.getByTestId('mapping-preview').click();
    await expect(page.getByTestId('mapping-preview-summary')).toContainText('50 rows previewed');
    expect(await page.getByTestId('preview-row').count()).toBe(50);
    await expect(page.getByTestId('preview-row').first()).toContainText('TX-');

    // The table reflects the JSON edit and shows the first previewed value per field.
    await page.getByTestId('mapping-view-table').click();
    await expect(page.getByTestId('mapping-source-occurred_at')).toHaveValue('Date');
    await expect(page.getByTestId('mapping-preview-value-reference')).toContainText('TX-');
    await page
      .getByTestId('mapping-row-category')
      .getByRole('button', { name: 'Upper case' })
      .click();
    await page.getByTestId('mapping-view-json').click();
    await expect(page.getByTestId('mapping-text')).toHaveValue(/"op": "upper"/);

    await page.getByTestId('mapping-save').click();
    await expect(page.getByTestId('mapping-status')).toContainText('Saved mapping version 1');

    await page.getByTestId('replay-run').first().click();
    await expect(page.getByTestId('replay-run-status').first()).toContainText('Replay queued');
  });

  test('defines a metric and a dimension', async () => {
    await open(page, '/admin/semantic/metrics/new');
    await page.getByTestId('definition-editor-tab-json').click();
    await fillJson(page, 'definition-editor-text', {
      key: metricKey,
      name: 'Total amount',
      entityType: typeKey,
      aggregation: 'sum',
      field: 'amount',
      format: { kind: 'money', currency: 'GBP' },
    });
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/semantic/metrics/${metricKey}$`));

    await open(page, '/admin/semantic/dimensions/new');
    await page.getByTestId('definition-editor-tab-json').click();
    await fillJson(page, 'definition-editor-text', {
      key: dimensionKey,
      name: 'Category',
      entityType: typeKey,
      field: 'category',
    });
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/semantic/dimensions/${dimensionKey}$`));

    await open(page, '/admin/semantic');
    await expect(page.getByTestId(`metrics-${metricKey}`)).toBeVisible();
    await expect(page.getByTestId(`dimensions-${dimensionKey}`)).toBeVisible();
  });

  test('shows the API validation issues next to the JSON form', async () => {
    await open(page, '/admin/semantic/metrics/new');
    await page.getByTestId('definition-editor-tab-json').click();
    await fillJson(page, 'definition-editor-text', {
      key: `broken_${suffix}`,
      name: 'Broken',
      entityType: typeKey,
      aggregation: 'sum',
    });
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByTestId('api-error')).toContainText('field');
  });

  test('creates and publishes a page and a menu', async () => {
    await open(page, '/admin/pages/new');
    await fillJson(page, 'config-editor-text', {
      kind: 'page',
      key: pageKey,
      title: `Overview ${suffix}`,
      permission: 'pages.view',
      filters: [{ dimension: dimensionKey, type: 'in', label: 'Category' }],
      layout: { columns: 12 },
      widgets: [
        {
          type: 'kpi_card',
          x: 0,
          y: 0,
          w: 4,
          h: 2,
          query: { metrics: [metricKey], dimensions: [] },
          options: { title: 'Total amount' },
        },
        {
          type: 'bar_chart',
          x: 4,
          y: 0,
          w: 8,
          h: 4,
          query: { metrics: [metricKey], dimensions: [dimensionKey] },
          options: { title: 'Amount by category' },
        },
        {
          type: 'table',
          x: 0,
          y: 4,
          w: 12,
          h: 6,
          query: { metrics: [metricKey], dimensions: [dimensionKey], limit: 100 },
          options: {},
        },
      ],
    });
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/pages/${pageKey}$`));
    await expect(page.getByTestId('config-versions')).toContainText('published version none');
    await page.getByTestId('publish').click();
    await expect(page.getByTestId('publish-status')).toContainText('Published version 1');
    await expect(page.getByTestId('config-versions')).toContainText('published version 1');
    await expect(page.getByTestId('preview-link')).toHaveAttribute(
      'href',
      new RegExp(`^http://tenant-c\\.localhost:${WEB_PORT}/${pageKey}\\?preview=1$`),
    );

    await open(page, '/admin/menus/new');
    await page.getByTestId('config-editor-tab-json').click();
    await fillJson(page, 'config-editor-text', {
      kind: 'menu',
      key: menuKey,
      items: [{ label: 'Overview', pageKey }],
    });
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/menus/${menuKey}$`));
    await page.getByTestId('publish').click();
    await expect(page.getByTestId('publish-status')).toContainText('Published version 1');
    await open(page, '/admin/menus');
    await expect(page.getByTestId(`menus-${menuKey}-published`)).toHaveText('1');
  });

  test('creates a user with the Editor role', async () => {
    await open(page, '/admin/users');
    const form = page.getByTestId('create-user-form');
    await form.getByLabel('Email').fill(userEmail);
    await form.getByLabel(/^Password/).fill('editor-password');
    await form.getByLabel('Editor').check();
    await form.getByRole('button', { name: 'Create user' }).click();
    await expect(page.getByTestId('create-user-status')).toContainText(`Created ${userEmail}`);
    await expect(page.getByTestId(`user-${userEmail}`)).toContainText('active');
    await expect(page.getByTestId(`user-roles-${userEmail}`).getByLabel('Editor')).toBeChecked();
  });

  test('the audit log lists every action of the walkthrough', async () => {
    await open(page, '/admin/audit');
    const actions = await page.getByTestId('audit-action').allTextContents();
    for (const expected of [
      'users.create',
      'config.publish',
      'config.save',
      'semantic.create',
      'parsers.create',
      'records.replay',
      'uploads.create',
      'entity_types.create',
      'auth.platform_act_as',
    ]) {
      expect(actions, `audit log should contain ${expected}`).toContain(expected);
    }
  });
});
