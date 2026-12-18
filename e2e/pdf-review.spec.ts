import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type APIResponse, type Page } from '@playwright/test';

/**
 * PDF extraction and the review queue (Spec 03, T3.5, R3.23 to R3.25) with the fake AI provider
 * (playwright.config.ts starts the API and the worker with `AI_PROVIDER=fake`; the recorded
 * outputs of packages/ai/fixtures key on the instruction and the PDF bytes). Tenant A's
 * administrator creates an entity type of its own, then through the console: a PDF source, an AI
 * parser with the demo instruction and a threshold of 0.95, an upload of the three demo PDFs
 * (printed rows at 0.97 are written; the scanned statement's rows at 0.9 and ST-904 at 0.55 wait
 * for review), a preview of the scanned document, a correction that the API refuses with a field
 * error and then accepts, a rejection, and the AI usage page. Names carry a per-run suffix, so the
 * spec runs again on a used database.
 */
const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = 'admin@tenant-a.local';
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const ROOT = resolve(import.meta.dirname, '..');
const PDF_DIR = resolve(ROOT, 'fixtures', 'demo', 'pdf');
const FILES = ['statement-2026-11.pdf', 'statement-2026-10.pdf', 'statement-2026-09-scanned.pdf'];
const SCANNED = 'statement-2026-09-scanned.pdf';
const DEMO_PARSER = JSON.parse(readFileSync(resolve(PDF_DIR, 'ai-parser.json'), 'utf8')) as {
  instruction: string;
};
const suffix = Date.now().toString(36);
const TYPE = `pdf_rows_${suffix}`;
const SOURCE = `Statements ${suffix}`;
/** Printed rows (8 + 40) pass 0.95; the scanned statement's six rows do not. */
const WRITTEN = 48;
const QUEUED = 6;

async function expectStatus(res: APIResponse, ok: readonly number[]): Promise<void> {
  if (!ok.includes(res.status()))
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
}

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function signIn(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/sign-in?next=/admin/sources`);
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(ADMIN_EMAIL);
}

interface ReviewListItem {
  id: string;
  status: string;
  values: Record<string, unknown>;
  decisionReason: string | null;
}

test.describe.configure({ mode: 'serial' });

test('a PDF source extracts records, holds uncertain ones for review, and reports AI usage', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await signIn(page);
  const api = page.request;

  const usage = await api.get(`${ORIGIN}/api/v1/ai/usage`);
  await expectStatus(usage, [200]);
  const provider = ((await usage.json()) as { gateway: { provider: string } }).gateway.provider;
  test.skip(
    provider !== 'fake',
    `the running API uses the ${provider} provider; stop it so Playwright starts one with AI_PROVIDER=fake`,
  );

  // An entity type of this run's own, shaped like the demo statements' rows.
  await expectStatus(
    await api.post(`${ORIGIN}/api/v1/entity-types`, {
      data: {
        key: TYPE,
        name: `PDF rows ${suffix}`,
        fields: [
          { key: 'reference', name: 'Reference', type: 'text', required: true },
          { key: 'occurred_at', name: 'Date', type: 'date', required: true },
          { key: 'amount', name: 'Amount', type: 'money', required: true },
          { key: 'counterparty', name: 'Counterparty', type: 'text' },
          { key: 'category', name: 'Category', type: 'category' },
        ],
        naturalKey: ['reference'],
        timeField: 'occurred_at',
      },
    }),
    [201],
  );

  // 1. A PDF source: the wizard skips the schedule for a connector that receives files.
  await open(page, '/admin/sources/new');
  await page.getByTestId('connector-card-pdf').click();
  await page.getByTestId('source-name').fill(SOURCE);
  await page.getByTestId('source-save').click();
  await expect(page.getByTestId('source-title')).toHaveText(SOURCE);
  await expect(page.getByTestId('hydrated')).toBeAttached();
  const sourceId = page.url().split('/admin/sources/')[1]?.split(/[?#]/)[0] ?? '';
  expect(sourceId).not.toBe('');

  // 2. The AI parser: target type, the demo instruction, a field hint and the threshold.
  await page.getByTestId('ai-parser-entity-type').selectOption(TYPE);
  await page.getByTestId('ai-parser-instruction').fill(DEMO_PARSER.instruction);
  await page.getByTestId('ai-hint-description-reference').fill('Reference column of the row');
  await page.getByTestId('ai-hint-example-reference').fill('ST-1101');
  await page.getByTestId('ai-parser-threshold').fill('0.95');
  await page.getByTestId('ai-parser-save').click();
  await expect(page.getByTestId('ai-parser-status')).toHaveText('Saved AI parser version 1.');

  // 3. Upload the three statements: one result per file.
  await page.getByTestId('file-drop-input').setInputFiles(FILES.map((f) => resolve(PDF_DIR, f)));
  await page.getByTestId('file-drop-upload').click();
  await expect(page.getByTestId('file-drop-summary')).toContainText('3 files accepted');
  for (const i of [0, 1, 2])
    await expect(page.getByTestId(`file-result-${i}`)).toHaveAttribute('data-status', 'accepted');

  // 4. The worker extracts: printed rows are written, the scanned statement's rows are queued.
  const runRow = page.getByTestId('source-runs-table').locator('tbody tr').first();
  await expect(async () => {
    await page.getByTestId('source-runs-refresh').click();
    await expect(runRow.getByTestId('run-status')).toHaveText('succeeded', { timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
  await expect(runRow.getByTestId('run-written')).toHaveText(String(WRITTEN));
  await expect(runRow.getByTestId('run-queued')).toHaveText(String(QUEUED));

  // 5. Preview the scanned statement without writing: every candidate would wait for review.
  await page.getByTestId('ai-parser-document').selectOption({ label: `${SCANNED} (1 page)` });
  await page.getByTestId('ai-parser-preview').click();
  await expect(page.getByTestId('ai-preview-summary')).toContainText(
    `${QUEUED} candidates: 0 would be written, ${QUEUED} would go to the review queue`,
  );
  await expect(page.getByTestId('ai-preview').locator('[data-outcome="review"]')).toHaveCount(
    QUEUED,
  );

  // 6. The source links to its pending items.
  await open(page, `/admin/sources/${sourceId}`);
  const pendingLink = page.getByTestId('source-pending-review');
  await expect(pendingLink).toHaveText(`${QUEUED} items waiting for review`);
  await pendingLink.click();
  await expect(page.getByRole('heading', { name: 'Review queue' })).toBeVisible();
  await expect(
    page.getByTestId('review-items').locator('tbody tr[data-status="pending"]'),
  ).toHaveCount(QUEUED);

  // 7. ST-904 (smudged amount, 0.55): a bad correction is refused beside the field, then fixed.
  await page
    .getByTestId('review-items')
    .locator('tbody tr', { hasText: 'ST-904' })
    .getByTestId('review-open')
    .click();
  await expect(page.getByTestId('review-item-title')).toBeVisible();
  await expect(page.getByTestId('hydrated')).toBeAttached();
  await expect(page.getByTestId('review-reason')).toContainText('below');
  await expect(page.getByTestId('review-confidence')).toHaveText('55%');
  await expect(page.getByTestId('review-document')).toBeAttached();
  await expect(page.getByTestId('review-input-reference')).toHaveValue('ST-904');
  await expect(page.getByTestId('review-approve')).toHaveText('Approve as extracted');
  const amount = page.getByTestId('review-input-amount');
  await amount.fill('twelve');
  await page.getByTestId('review-approve').click();
  await expect(page.getByTestId('review-field-amount')).toHaveAttribute('data-invalid', 'true');
  await expect(page.getByTestId('review-field-amount').getByRole('alert').first()).toBeVisible();
  await amount.fill('1874.34');
  await expect(page.getByTestId('review-approve')).toHaveText('Approve with corrections');
  await page.getByTestId('review-approve').click();

  // 8. The next pending item opens; reject it with a reason.
  await expect(page.getByTestId('review-decided')).toContainText(
    'approved with corrections and written with confidence 1',
  );
  await expect(page.getByTestId('hydrated')).toBeAttached();
  const rejectedReference = await page.getByTestId('review-input-reference').inputValue();
  expect(rejectedReference).not.toBe('ST-904');
  await page.getByTestId('review-reject-reason').fill('Row already entered by hand');
  await page.getByTestId('review-reject').click();
  await expect(page.getByTestId('review-decided')).toContainText('Previous item rejected.');

  // The decisions as the API records them, and the corrected record.
  const list = await api.get(
    `${ORIGIN}/api/v1/review-items?status=all&sourceId=${sourceId}&limit=50`,
  );
  await expectStatus(list, [200]);
  const items = ((await list.json()) as { items: ReviewListItem[] }).items;
  const byReference = (ref: string) => items.find((i) => i.values['reference'] === ref);
  expect(byReference('ST-904')?.status).toBe('approved');
  expect(byReference(rejectedReference)).toMatchObject({
    status: 'rejected',
    decisionReason: 'Row already entered by hand',
  });
  expect(items.filter((i) => i.status === 'pending')).toHaveLength(QUEUED - 2);
  const records = await api.get(`${ORIGIN}/api/v1/entity-types/${TYPE}/records?limit=100`);
  await expectStatus(records, [200]);
  const rows = (
    (await records.json()) as {
      total: number;
      items: { data: Record<string, unknown>; confidence: number }[];
    }
  ).items;
  const corrected = rows.find((r) => r.data['reference'] === 'ST-904');
  expect(corrected?.confidence).toBe(1);
  expect(JSON.stringify(corrected?.data['amount'])).toContain('1874.34');
  expect(rows).toHaveLength(WRITTEN + 1);

  // 9. AI usage: the extraction calls of this run, tokens against the limit.
  await open(page, '/admin/ai-usage');
  await expect(page.getByTestId('ai-usage-tenant')).toBeVisible();
  await expect(page.getByTestId('ai-usage-meter-text')).toContainText('tokens');
  await expect(page.getByTestId('ai-usage-by-purpose')).toContainText('Record extraction');
  expect(
    await page.locator('[data-testid="ai-usage-call"][data-purpose="extract_records"]').count(),
  ).toBeGreaterThanOrEqual(FILES.length + 1);
  await expect(page.getByTestId('ai-usage-cost')).not.toHaveText('');
});
