import { expect, test, type APIResponse, type Page } from '@playwright/test';

/**
 * Record lineage (Spec 02, T2.20, R2.24). Tenant A's administrator creates an entity type of its
 * own, saves a mapping and uploads a CSV; once the worker has parsed it, the records list opens a
 * record's lineage drawer: the uploaded file with a working download link, the run, the parser,
 * the confidence and the raw payload exactly as uploaded.
 */
const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = 'admin@tenant-a.local';
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const suffix = Date.now().toString(36);
const TYPE = `lineage_${suffix}`;
const FILE = `lineage-${suffix}.csv`;
const CSV = 'Code,Label\nL-1,First row\nL-2,Second row\n';

async function expectStatus(res: APIResponse, ok: readonly number[]): Promise<void> {
  if (!ok.includes(res.status()))
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
}

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function signIn(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/sign-in?next=/admin/records`);
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(ADMIN_EMAIL);
}

/** Entity type, mapping and upload through the API; the worker parses the upload. */
async function uploadParsedRecords(page: Page): Promise<void> {
  const api = page.request;
  const base = `${ORIGIN}/api/v1/entity-types`;
  await expectStatus(
    await api.post(base, {
      data: {
        key: TYPE,
        name: `Lineage ${suffix}`,
        fields: [
          { key: 'code', name: 'Code', type: 'text', required: true },
          { key: 'label', name: 'Label', type: 'text' },
        ],
        naturalKey: ['code'],
      },
    }),
    [201],
  );
  await expectStatus(
    await api.put(`${base}/${TYPE}/parser`, {
      data: {
        kind: 'mapping',
        entityType: TYPE,
        columns: [
          { source: 'Code', target: 'code' },
          { source: 'Label', target: 'label' },
        ],
        locale: {
          decimal: '.',
          dateFormat: 'dd/MM/yyyy',
          timezone: 'Europe/London',
          currency: 'GBP',
        },
      },
    }),
    [200, 201],
  );
  await expectStatus(
    await api.post(`${base}/${TYPE}/uploads`, {
      multipart: { file: { name: FILE, mimeType: 'text/csv', buffer: Buffer.from(CSV) } },
    }),
    [201],
  );
  await expect
    .poll(
      async () => {
        const res = await api.get(`${base}/${TYPE}/records?limit=10`);
        await expectStatus(res, [200]);
        return ((await res.json()) as { total: number }).total;
      },
      { timeout: 120_000, intervals: [1000, 2000, 3000] },
    )
    .toBe(2);
}

test('a record opens its lineage: file, run, parser, confidence and raw payload', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await signIn(page);
  await uploadParsedRecords(page);

  await open(page, '/admin/records');
  await page.getByTestId(`record-type-${TYPE}`).click();
  await expect(page.getByTestId('records-table')).toBeVisible();
  await expect(page.getByTestId('record-row')).toHaveCount(2);

  const row = page.getByTestId('record-row').filter({ hasText: 'L-1' });
  await row.getByTestId('record-lineage-open').click();
  const drawer = page.getByTestId('record-lineage');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('lineage-headline')).toHaveText(
    `From 1 raw record: ${FILE} (File upload).`,
  );
  await expect(drawer.getByTestId('lineage-record')).toContainText('First row');
  await expect(drawer.getByTestId('lineage-parser')).toHaveText('Mapping v1');
  await expect(drawer.getByTestId('lineage-confidence')).toHaveText('100%');
  await expect(drawer.getByTestId('lineage-entry')).toHaveCount(1);
  await expect(drawer.getByTestId('lineage-connector')).toHaveText('File upload');
  await expect(drawer.getByTestId('lineage-external-id')).toHaveText('row:2');
  await expect(drawer.getByTestId('lineage-payload')).toContainText('"Label": "First row"');

  const link = drawer.getByTestId('lineage-file-link');
  await expect(link).toHaveText(FILE);
  const href = await link.getAttribute('href');
  expect(href).toMatch(/^\/api\/v1\/entity-types\/.+\/lineage\/raw\/.+\/file$/);
  const download = await page.request.get(`${ORIGIN}${href ?? ''}`);
  await expectStatus(download, [200]);
  expect(await download.text()).toBe(CSV);

  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
});
