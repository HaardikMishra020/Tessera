import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * The Spec 03 gate scenario (docs/specs/03-unstructured-ingestion.md, section 2), end to end, on
 * the seeded `demo` tenant (`pnpm demo:seed`, which creates the PDF source `Statements` with the
 * AI parser on `transaction` and uploads and parses the three demo statements, R3.26). The
 * evidence a person reviews before ticking the gate is written into docs/specs/evidence/03/ when
 * GATE_EVIDENCE=1 (set by `pnpm gate:03`); without it every step and screenshot still runs, into
 * test-results/gate-03, so `pnpm test:e2e` never rewrites the evidence.
 *
 * The demo administrator opens the PDF source: the seed's upload run with written and queued
 * counts, one raw record per file (uploading the three files again through the file drop stores
 * nothing new), the AI parser and a preview on the scanned statement. In the review queue, with
 * the document page beside the form, the administrator corrects and approves one item, approves
 * another as extracted and rejects a third; the approved values reach the record store with
 * lineage to the PDF (the lineage drawer of T2.20 and its file link). The Viewer's Overview counts
 * every typed record, the PDF ones included. The AI usage page lists the extraction calls with
 * tokens and cost. Tenants A and B see none of it.
 *
 * Provider: the API and worker run with `E2E_AI_PROVIDER` (the runner passes `.env`'s
 * `AI_PROVIDER`, default `fake`). With `fake` the recorded outputs make the counts exact (48
 * written, 6 queued on a fresh seed); with a real provider the model decides, so the assertions
 * are "at least one written, at least two queued" and the README records what happened.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_ORIGINS = {
  'tenant-a': `http://tenant-a.localhost:${WEB_PORT}`,
  'tenant-b': `http://tenant-b.localhost:${WEB_PORT}`,
} as const;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';
const DEMO_VIEWER = 'viewer@demo.local';

const ROOT = resolve(import.meta.dirname, '..');
const WRITE_EVIDENCE = process.env['GATE_EVIDENCE'] === '1';
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/03');
const SCREENSHOT_DIR = WRITE_EVIDENCE ? EVIDENCE_DIR : resolve(ROOT, 'test-results/gate-03');
const VIEWPORT = { width: 1280, height: 800 };

/** What `pnpm demo:seed` creates (packages/db/src/demo/pdf-source.ts). */
const SOURCE_NAME = 'Statements';
const PDF_DIR = resolve(ROOT, 'fixtures/demo/pdf');
const FILES = ['statement-2026-11.pdf', 'statement-2026-10.pdf', 'statement-2026-09-scanned.pdf'];
const SCANNED = 'statement-2026-09-scanned.pdf';
const THRESHOLD = 0.95;
const DEMO_PARSER = JSON.parse(readFileSync(resolve(PDF_DIR, 'ai-parser.json'), 'utf8')) as {
  instruction: string;
  entityType: string;
};
/** The fake provider's recorded outputs with the demo threshold: printed rows 8 + 40, scanned 6. */
const FAKE = { written: 48, queued: 6, scannedCandidates: 6 };
/** The smudged row of the scanned statement; the correction story centres on it. */
const SMUDGED = 'ST-904';
const REJECT_REASON = 'Duplicate of a movement already entered by hand';

/**
 * The amounts printed on the statements, from the recorded outputs in packages/ai/fixtures (written
 * by `pnpm ai:fixtures demo` from the same rows `pnpm demo:pdfs` prints). A correction restores
 * the printed amount when the model read another; when it read the printed one (the fake provider
 * always does), the scripted correction transposes two digits so the correction path still runs.
 */
const PRINTED_AMOUNTS: ReadonlyMap<string, string> = (() => {
  const dir = resolve(ROOT, 'packages/ai/fixtures');
  const amounts = new Map<string, string>();
  for (const file of readdirSync(dir).filter((f) => f.startsWith('demo-statement-'))) {
    const fixture = JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as {
      responses: {
        output: { records: { fields: { reference?: string; amount?: { amount?: string } } }[] };
      }[];
    };
    for (const r of fixture.responses[0]?.output.records ?? [])
      if (r.fields.reference && r.fields.amount?.amount)
        amounts.set(r.fields.reference, r.fields.amount.amount);
  }
  return amounts;
})();

// ---------------------------------------------------------------------------------------------
// Types of the API responses read here.
// ---------------------------------------------------------------------------------------------

interface SourceView {
  id: string;
  name: string;
  connector: string;
  health: string;
}

interface RunView {
  id: string;
  trigger: string;
  status: string;
  fetched: number;
  written: number;
  merged: number;
  rejected: number;
  error: string | null;
  startedAt: string;
  metadata: Record<string, unknown>;
}

interface DocumentView {
  rawRecordId: string;
  fileName: string | null;
  pageCount: number | null;
  pagesWithText: number | null;
}

interface ReviewItemView {
  id: string;
  status: string;
  reason: string;
  values: Record<string, unknown>;
  confidence: number;
  errors: unknown[];
  source: { id: string; name: string };
  document: { fileName: string | null };
  decisionReason: string | null;
  recordId: string | null;
}

interface RecordView {
  id: string;
  data: Record<string, unknown>;
  confidence: number;
}

interface LineageView {
  record: { id: string; data: Record<string, unknown>; confidence: number };
  sources: {
    source: { id: string; name: string; connectorType: string };
    run: { id: string; trigger: string };
    parser: { kind: string; version: number } | null;
    file: { name: string; downloadPath: string } | null;
  }[];
}

interface UsageGroup {
  key: string;
  calls: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  unpricedCalls: number;
}

interface UsageView {
  month: string;
  gateway: { provider: string; model: string };
  totals: UsageGroup;
  byPurpose: UsageGroup[];
  byModel: UsageGroup[];
  recent: {
    id: string;
    purpose: string;
    provider: string;
    model: string;
    outcome: string;
    tokens: number;
    costUsd: number | null;
    runId: string | null;
  }[];
  limit: { tokens: number; source: string };
}

// ---------------------------------------------------------------------------------------------
// Evidence collected while the scenario runs and written at the end.
// ---------------------------------------------------------------------------------------------

interface Decision {
  kind: 'corrected' | 'approved' | 'rejected';
  itemId: string;
  reference: string;
  file: string;
  confidence: number;
  detail: string;
  recordId: string | null;
  recordConfidence: number | null;
}

interface IsolationCheck {
  tenant: string;
  description: string;
  status: number;
  outcome: string;
}

const evidence = {
  startedAt: new Date().toISOString(),
  steps: [] as { title: string; screenshot: string; notes: string[] }[],
  failures: [] as string[],
  provider: '',
  model: '',
  source: null as SourceView | null,
  seedRun: null as RunView | null,
  documents: [] as DocumentView[],
  reupload: '',
  preview: '',
  pendingBefore: 0,
  decisions: [] as Decision[],
  pendingAfter: 0,
  recordsBefore: 0,
  recordsAfter: 0,
  writtenLineage: '',
  overviewRecords: '',
  usage: null as UsageView | null,
  isolation: [] as IsolationCheck[],
};

async function recordStep(page: Page, file: string, title: string, notes: string[] = []) {
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, file), fullPage: false });
  evidence.steps.push({ title, screenshot: file, notes });
}

// ---------------------------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------------------------

async function expectStatus(res: APIResponse, allowed: number[]): Promise<void> {
  if (!allowed.includes(res.status()))
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
}

async function getJson<T>(api: APIRequestContext, url: string): Promise<T> {
  const res = await api.get(url);
  await expectStatus(res, [200]);
  return (await res.json()) as T;
}

async function open(page: Page, origin: string, path: string): Promise<void> {
  await page.goto(`${origin}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function signInBrowser(page: Page, origin: string, email: string): Promise<void> {
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(email);
}

async function signInApi(api: APIRequestContext, origin: string, email: string): Promise<void> {
  await expectStatus(
    await api.post(`${origin}/api/v1/auth/sign-in`, { data: { email, password: TENANT_PASSWORD } }),
    [200, 201],
  );
}

/** The gate runs on the seeded demo tenant; without `pnpm demo:seed` it is skipped, not failed. */
async function demoTenantSeeded(api: APIRequestContext): Promise<boolean> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
    data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
  });
  return res.ok();
}

function referenceOf(item: { values: Record<string, unknown> }): string {
  const ref = item.values['reference'];
  return typeof ref === 'string' ? ref : '(no reference)';
}

async function pendingItems(api: APIRequestContext, sourceId: string): Promise<ReviewItemView[]> {
  const page = await getJson<{ items: ReviewItemView[] }>(
    api,
    `${DEMO_ORIGIN}/api/v1/review-items?status=pending&sourceId=${sourceId}&limit=100`,
  );
  return page.items;
}

async function countRecords(api: APIRequestContext): Promise<number> {
  return (
    await getJson<{ total: number }>(
      api,
      `${DEMO_ORIGIN}/api/v1/entity-types/transaction/records?limit=1`,
    )
  ).total;
}

async function lineageOf(api: APIRequestContext, recordId: string): Promise<LineageView> {
  return getJson<LineageView>(
    api,
    `${DEMO_ORIGIN}/api/v1/entity-types/transaction/records/${recordId}/lineage`,
  );
}

/** The value a correction sets: the printed amount, or a transposition when the model read it. */
function correctedAmount(reference: string, extracted: string): string {
  const printed = PRINTED_AMOUNTS.get(reference);
  if (printed && Number(printed) !== Number(extracted)) return printed;
  const [whole = '0', cents = '00'] = Number(extracted).toFixed(2).split('.');
  const digits = whole.split('');
  const i = digits.length - 2;
  if (i >= 0 && digits[i] !== digits[i + 1]) {
    [digits[i], digits[i + 1]] = [digits[i + 1] ?? '', digits[i] ?? ''];
    return `${digits.join('')}.${cents}`;
  }
  return (Number(extracted) + 1).toFixed(2);
}

// ---------------------------------------------------------------------------------------------
// The scenario.
// ---------------------------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('Spec 03 gate', () => {
  test.setTimeout(300_000);
  let admin: Page;
  let api: APIRequestContext;
  let source: SourceView;
  let isFake = false;
  /** The items this run decides, chosen from the pending queue in step 4. */
  let toCorrect: ReviewItemView;
  let toApprove: ReviewItemView;
  let toReject: ReviewItemView | null = null;

  test.beforeAll(async ({ browser, request }) => {
    test.skip(
      !(await demoTenantSeeded(request)),
      'tenant demo is not seeded: run pnpm demo:seed or pnpm gate:03',
    );
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const context = await browser.newContext({ viewport: VIEWPORT });
    admin = await context.newPage();
    api = admin.request;
  });

  test.afterEach(({ browserName }, testInfo) => {
    if (browserName && testInfo.status !== testInfo.expectedStatus)
      evidence.failures.push(`${testInfo.title}: ${testInfo.error?.message ?? 'failed'}`);
  });

  test.afterAll(async () => {
    await admin?.context().close();
    if (WRITE_EVIDENCE) writeEvidence();
  });

  test('1. the demo administrator opens the PDF source; the gateway names its provider', async () => {
    await signInBrowser(admin, DEMO_ORIGIN, DEMO_ADMIN);
    const usage = await getJson<UsageView>(api, `${DEMO_ORIGIN}/api/v1/ai/usage`);
    evidence.provider = usage.gateway.provider;
    evidence.model = usage.gateway.model;
    isFake = usage.gateway.provider === 'fake';

    const sources = await getJson<SourceView[]>(api, `${DEMO_ORIGIN}/api/v1/sources`);
    const found = sources.find((s) => s.name === SOURCE_NAME && s.connector === 'pdf');
    if (!found)
      throw new Error(
        `the demo tenant has no PDF source "${SOURCE_NAME}": run pnpm demo:seed (T3.6 adds it)`,
      );
    source = found;
    evidence.source = found;

    await open(admin, DEMO_ORIGIN, '/admin/sources');
    await expect(admin.getByTestId(`source-row-${source.id}`)).toBeVisible();
    await open(admin, DEMO_ORIGIN, `/admin/sources/${source.id}`);
    await expect(admin.getByTestId('source-title')).toHaveText(SOURCE_NAME);
    await expect(admin.getByTestId('source-pending-review')).toContainText('waiting for review');
    await recordStep(admin, '01-pdf-source.png', 'The PDF source on the demo tenant', [
      `Signed in as ${DEMO_ADMIN} on ${DEMO_ORIGIN}. Source \`${SOURCE_NAME}\` (connector \`pdf\`, health ${found.health}); header: "${(await admin.getByTestId('source-pending-review').textContent()) ?? ''}".`,
      `The API's AI gateway: provider \`${usage.gateway.provider}\`, model \`${usage.gateway.model}\` (\`GET /ai/usage\`).`,
    ]);
  });

  test('2. one raw record per file; the seed run wrote records and queued others; a re-upload stores nothing', async () => {
    const runs = await getJson<RunView[]>(
      api,
      `${DEMO_ORIGIN}/api/v1/sources/${source.id}/runs?limit=100`,
    );
    // The seed's upload: the oldest upload run that received files.
    const seedRun = runs.filter((r) => r.trigger === 'upload' && r.fetched > 0).at(-1);
    if (!seedRun) throw new Error('no upload run with files on the PDF source: run pnpm demo:seed');
    if (seedRun.status !== 'succeeded')
      throw new Error(
        `the seed's parse of the statements did not succeed (status ${seedRun.status}: ${seedRun.error ?? 'no error'}); check the AI provider settings and run pnpm demo:seed again`,
      );
    evidence.seedRun = seedRun;
    const queued = Number(seedRun.metadata['queued'] ?? 0);
    expect(seedRun.fetched).toBe(FILES.length);
    if (isFake) {
      expect(seedRun.written).toBe(FAKE.written);
      expect(queued).toBe(FAKE.queued);
    } else {
      expect(seedRun.written, 'at least one record written').toBeGreaterThanOrEqual(1);
      expect(queued, 'at least two items queued for review').toBeGreaterThanOrEqual(2);
    }

    const documents = await getJson<DocumentView[]>(
      api,
      `${DEMO_ORIGIN}/api/v1/sources/${source.id}/documents`,
    );
    evidence.documents = documents;
    expect(documents.map((d) => d.fileName).sort()).toEqual([...FILES].sort());

    // The same three files through the console's file drop: each is recognised by content.
    await open(admin, DEMO_ORIGIN, `/admin/sources/${source.id}`);
    await admin.getByTestId('file-drop-input').setInputFiles(FILES.map((f) => resolve(PDF_DIR, f)));
    await admin.getByTestId('file-drop-upload').click();
    const summary = admin.getByTestId('file-drop-summary');
    await expect(summary).toContainText('0 files accepted, 3 duplicates skipped');
    for (const i of [0, 1, 2])
      await expect(admin.getByTestId(`file-result-${i}`)).toHaveAttribute(
        'data-status',
        'duplicate',
      );
    evidence.reupload = (await summary.textContent()) ?? '';
    const after = await getJson<DocumentView[]>(
      api,
      `${DEMO_ORIGIN}/api/v1/sources/${source.id}/documents`,
    );
    expect(after).toHaveLength(FILES.length);

    await admin.locator('#files').scrollIntoViewIfNeeded();
    await recordStep(admin, '02-upload-results.png', 'Upload results: one raw record per file', [
      `Documents held (\`GET /sources/:id/documents\`): ${documents.map((d) => `${d.fileName} (${d.pageCount ?? '?'} pages, ${d.pagesWithText ?? '?'} with a text layer)`).join('; ')}.`,
      `Uploading the three files again from the file drop: "${evidence.reupload}" Still ${after.length} documents.`,
    ]);

    const seedRow = admin.getByTestId(`run-row-${seedRun.id}`);
    await seedRow.scrollIntoViewIfNeeded();
    await expect(seedRow.getByTestId('run-written')).toHaveText(String(seedRun.written));
    await expect(seedRow.getByTestId('run-queued')).toHaveText(String(queued));
    await recordStep(admin, '03-runs.png', 'The seed run: written and queued counts', [
      `Upload run \`${seedRun.id}\` (the seed's, through the worker's parse step): status ${seedRun.status}, fetched ${seedRun.fetched} raw records, written ${seedRun.written}, merged ${seedRun.merged}, queued for review ${queued}, rejected ${seedRun.rejected}.`,
      'The re-upload is the newest run: succeeded, nothing fetched.',
    ]);
  });

  test('3. the AI parser targets transaction; a preview on the scanned statement writes nothing', async () => {
    test.setTimeout(240_000);
    const recordsBefore = await countRecords(api);
    await open(admin, DEMO_ORIGIN, `/admin/sources/${source.id}`);
    await expect(admin.getByTestId('ai-parser-entity-type')).toHaveValue(DEMO_PARSER.entityType);
    await expect(admin.getByTestId('ai-parser-instruction')).toHaveValue(DEMO_PARSER.instruction);
    await expect(admin.getByTestId('ai-parser-threshold')).toHaveValue(String(THRESHOLD));

    const scanned = evidence.documents.find((d) => d.fileName === SCANNED);
    if (!scanned) throw new Error(`${SCANNED} is not among the documents`);
    await admin.getByTestId('ai-parser-document').selectOption(scanned.rawRecordId);
    await admin.getByTestId('ai-parser-preview').click();
    const summary = admin.getByTestId('ai-preview-summary');
    await expect(summary).toBeVisible({ timeout: 180_000 });
    await expect(summary).toContainText('would be written');
    if (isFake)
      await expect(summary).toContainText(
        `${FAKE.scannedCandidates} candidates: 0 would be written, ${FAKE.scannedCandidates} would go to the review queue`,
      );
    evidence.preview = (await summary.textContent()) ?? '';
    expect(await countRecords(api), 'a preview writes nothing').toBe(recordsBefore);
    await admin.getByTestId('ai-parser-editor').scrollIntoViewIfNeeded();
    await recordStep(admin, '04-ai-parser-preview.png', 'AI parser and preview', [
      `Target \`${DEMO_PARSER.entityType}\`, the instruction of \`fixtures/demo/pdf/ai-parser.json\`, threshold ${THRESHOLD}.`,
      `Preview on ${SCANNED}: "${evidence.preview}" The typed record count stayed ${recordsBefore}.`,
    ]);
  });

  test('4. the review queue lists the held candidates; the document page sits beside the form', async () => {
    const pending = await pendingItems(api, source.id);
    evidence.pendingBefore = pending.length;
    const approvable = pending.filter((i) => i.errors.length === 0);
    const smudged = pending.find((i) => referenceOf(i) === SMUDGED);
    const correct = smudged ?? approvable[0] ?? pending[0];
    const approve = approvable.find((i) => i.id !== correct?.id);
    if (!correct || !approve)
      throw new Error(
        `the gate needs at least two pending items on ${SOURCE_NAME} (one to correct, one to approve) and found ${pending.length}${pending.length > 0 ? ' (or none without validation errors to approve as extracted)' : ''}; on a used database run pnpm gate:03 without --keep-data`,
      );
    toCorrect = correct;
    toApprove = approve;
    toReject = pending.find((i) => i.id !== correct.id && i.id !== approve.id) ?? null;
    if (isFake) expect(toReject, 'the fake provider queues six items').not.toBeNull();

    await open(admin, DEMO_ORIGIN, `/admin/sources/${source.id}`);
    await admin.getByTestId('source-pending-review').click();
    await expect(admin.getByRole('heading', { name: 'Review queue' })).toBeVisible();
    await expect(
      admin.getByTestId('review-items').locator('tbody tr[data-status="pending"]'),
    ).toHaveCount(pending.length);
    await recordStep(admin, '05-review-queue.png', 'Review queue of the PDF source', [
      `${pending.length} pending items: ${pending.map((i) => `${referenceOf(i)} (${Math.round(i.confidence * 100)}%, ${i.reason}, ${i.document.fileName ?? '?'})`).join('; ')}.`,
    ]);

    await open(admin, DEMO_ORIGIN, `/admin/review/${toCorrect.id}`);
    await expect(admin.getByTestId('review-item-title')).toBeVisible();
    await expect(admin.getByTestId('review-document')).toBeAttached();
    await expect(admin.getByTestId('review-reason')).toBeVisible();
    await expect(admin.getByTestId('review-input-reference')).toHaveValue(referenceOf(toCorrect));
    await recordStep(admin, '06-review-item-document.png', 'A held item beside its document page', [
      `${referenceOf(toCorrect)} from ${toCorrect.document.fileName ?? '?'}: confidence ${Math.round(toCorrect.confidence * 100)}%, reason "${(await admin.getByTestId('review-reason').textContent())?.trim() ?? ''}". The PDF is embedded at the page the evidence cites.`,
    ]);
  });

  test('5. correct and approve one, approve one as extracted, reject one', async () => {
    evidence.recordsBefore = await countRecords(api);

    // Correct the amount, then approve: the record is written with confidence 1.
    await open(admin, DEMO_ORIGIN, `/admin/review/${toCorrect.id}`);
    const amount = admin.getByTestId('review-input-amount');
    const extracted = await amount.inputValue();
    const reference = referenceOf(toCorrect);
    const corrected = correctedAmount(reference, extracted);
    await amount.fill(corrected);
    await expect(admin.getByTestId('review-approve')).toHaveText('Approve with corrections');
    await admin.getByTestId('review-approve').click();
    await expect(admin.getByTestId('review-decided')).toContainText('approved');
    await recordStep(admin, '07-corrected-and-approved.png', 'Corrected and approved', [
      `${reference}: amount ${extracted} corrected to ${corrected}${PRINTED_AMOUNTS.get(reference) === corrected ? ' (the printed amount)' : ' (scripted transposition: the model had read the printed amount)'}, then approved; the console moved on to the next pending item.`,
    ]);

    // Approve another exactly as extracted: the record keeps the extracted confidence.
    await open(admin, DEMO_ORIGIN, `/admin/review/${toApprove.id}`);
    await expect(admin.getByTestId('review-approve')).toHaveText('Approve as extracted');
    await admin.getByTestId('review-approve').click();
    await expect(admin.getByTestId('review-decided')).toContainText('approved');
    await recordStep(admin, '08-approved.png', 'Approved as extracted', [
      `${referenceOf(toApprove)} approved without changes.`,
    ]);

    if (toReject) {
      await open(admin, DEMO_ORIGIN, `/admin/review/${toReject.id}`);
      await admin.getByTestId('review-reject-reason').fill(REJECT_REASON);
      await admin.getByTestId('review-reject').click();
      await expect(admin.getByTestId('review-decided')).toContainText('rejected');
      await recordStep(admin, '09-rejected.png', 'Rejected with a reason', [
        `${referenceOf(toReject)} rejected: "${REJECT_REASON}".`,
      ]);
    }

    // The decisions as the API records them.
    const decided = async (id: string) =>
      getJson<ReviewItemView>(api, `${DEMO_ORIGIN}/api/v1/review-items/${id}`);
    const c = await decided(toCorrect.id);
    const a = await decided(toApprove.id);
    expect(c.status).toBe('approved');
    expect(a.status).toBe('approved');
    expect(c.recordId).not.toBeNull();
    expect(a.recordId).not.toBeNull();
    const cRecord = await lineageOf(api, c.recordId ?? '');
    const aRecord = await lineageOf(api, a.recordId ?? '');
    expect(cRecord.record.confidence).toBe(1);
    expect(JSON.stringify(cRecord.record.data['amount'])).toContain(corrected);
    expect(aRecord.record.confidence).toBeCloseTo(toApprove.confidence, 6);
    evidence.decisions.push(
      {
        kind: 'corrected',
        itemId: c.id,
        reference,
        file: c.document.fileName ?? '?',
        confidence: toCorrect.confidence,
        detail: `amount ${extracted} → ${corrected}`,
        recordId: c.recordId,
        recordConfidence: cRecord.record.confidence,
      },
      {
        kind: 'approved',
        itemId: a.id,
        reference: referenceOf(a),
        file: a.document.fileName ?? '?',
        confidence: toApprove.confidence,
        detail: 'as extracted',
        recordId: a.recordId,
        recordConfidence: aRecord.record.confidence,
      },
    );
    if (toReject) {
      const r = await decided(toReject.id);
      expect(r).toMatchObject({
        status: 'rejected',
        decisionReason: REJECT_REASON,
        recordId: null,
      });
      evidence.decisions.push({
        kind: 'rejected',
        itemId: r.id,
        reference: referenceOf(r),
        file: r.document.fileName ?? '?',
        confidence: toReject.confidence,
        detail: `reason "${REJECT_REASON}"`,
        recordId: null,
        recordConfidence: null,
      });
    }
    evidence.pendingAfter = (await pendingItems(api, source.id)).length;
    expect(evidence.pendingAfter).toBe(evidence.pendingBefore - evidence.decisions.length);
  });

  test('6. approved records reach the record store with lineage to the PDF', async () => {
    // Both approvals created a record (their references were held, never written).
    evidence.recordsAfter = await countRecords(api);
    expect(evidence.recordsAfter).toBeGreaterThanOrEqual(evidence.recordsBefore + 2);

    // A record the parser wrote directly, found newest first: lineage to its statement.
    let written: RecordView | undefined;
    for (let offset = 0; !written && offset < evidence.recordsAfter; offset += 500) {
      const page = await getJson<{ items: RecordView[] }>(
        api,
        `${DEMO_ORIGIN}/api/v1/entity-types/transaction/records?limit=500&offset=${offset}`,
      );
      written = page.items.find(
        (r) =>
          typeof r.data['reference'] === 'string' &&
          r.data['reference'].startsWith('ST-') &&
          r.confidence < 1 &&
          !evidence.decisions.some((d) => d.recordId === r.id),
      );
      if (page.items.length === 0) break;
    }
    if (!written) throw new Error('no record written by the AI parser found');
    const writtenLineage = await lineageOf(api, written.id);
    const entry = writtenLineage.sources[0];
    expect(entry?.source.id).toBe(source.id);
    expect(entry?.parser?.kind).toBe('ai');
    expect(FILES).toContain(entry?.file?.name ?? '');
    evidence.writtenLineage = `${String(written.data['reference'])} (confidence ${written.confidence}) ← ${entry?.file?.name ?? '?'}, ${entry?.source.name ?? '?'}, run ${entry?.run.id ?? '?'} (${entry?.run.trigger ?? '?'}), AI parser v${entry?.parser?.version ?? '?'}`;

    // The corrected record in the console's lineage drawer, with its file link.
    const corrected = evidence.decisions.find((d) => d.kind === 'corrected');
    await open(admin, DEMO_ORIGIN, '/admin/records/transaction');
    const row = admin.getByTestId('record-row').filter({ hasText: corrected?.reference ?? '' });
    await expect(row).toHaveCount(1);
    await row.getByTestId('record-lineage-open').click();
    const drawer = admin.getByTestId('record-lineage');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('lineage-headline')).toContainText(corrected?.file ?? '');
    await expect(drawer.getByTestId('lineage-confidence')).toHaveText('100%');
    const link = drawer.getByTestId('lineage-file-link');
    await expect(link).toHaveText(corrected?.file ?? '');
    const href = (await link.getAttribute('href')) ?? '';
    const download = await api.get(`${DEMO_ORIGIN}${href}`);
    await expectStatus(download, [200]);
    expect((await download.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    await recordStep(admin, '10-lineage-drawer.png', 'Lineage of the corrected record', [
      `${corrected?.reference ?? '?'}: "${(await drawer.getByTestId('lineage-headline').textContent()) ?? ''}", confidence 100%; the file link downloads the stored PDF (\`${href}\`).`,
      `A record the parser wrote directly: ${evidence.writtenLineage}.`,
      `Typed \`transaction\` records: ${evidence.recordsBefore} before the decisions, ${evidence.recordsAfter} after.`,
    ]);
    await admin.keyboard.press('Escape');
  });

  test("7. the Viewer's Overview counts every typed record, the PDF ones included", async ({
    browser,
  }) => {
    const page = await viewerPage(browser);
    await page.goto(`${DEMO_ORIGIN}/overview`);
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    const kpis = page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value');
    await expect(kpis).toHaveCount(3);
    // The record count KPI equals the typed record total, which includes the PDF records.
    await expect(async () => {
      const total = await countRecords(api);
      await page.reload();
      await expect(kpis.nth(1)).toHaveText(total.toLocaleString('en-GB'), { timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
    evidence.overviewRecords = (await kpis.nth(1).textContent()) ?? '';
    await recordStep(page, '11-overview.png', 'Overview on demo.localhost', [
      `Signed in as ${DEMO_VIEWER}. KPI records ${evidence.overviewRecords}, equal to the typed \`transaction\` total from \`GET /entity-types/transaction/records\`, which holds the PDF records (written ${evidence.seedRun?.written ?? '?'} by the seed's run, plus the approvals). Total ${(await kpis.nth(0).textContent()) ?? ''}.`,
    ]);
    await page.context().close();
  });

  test('8. the AI usage page shows each call with tokens and cost', async () => {
    const usage = await getJson<UsageView>(api, `${DEMO_ORIGIN}/api/v1/ai/usage`);
    evidence.usage = usage;
    const extract = usage.byPurpose.find((p) => p.key === 'extract_records');
    expect(extract?.calls ?? 0, 'extraction calls this month').toBeGreaterThanOrEqual(1);
    await open(admin, DEMO_ORIGIN, '/admin/ai-usage');
    await expect(admin.getByTestId('ai-usage-tenant')).toBeVisible();
    await expect(admin.getByTestId('ai-usage-meter-text')).toContainText('tokens');
    await expect(admin.getByTestId('ai-usage-by-purpose')).toContainText('Record extraction');
    expect(
      await admin.locator('[data-testid="ai-usage-call"][data-purpose="extract_records"]').count(),
    ).toBeGreaterThanOrEqual(1);
    await expect(admin.getByTestId('ai-usage-cost')).not.toHaveText('');
    await recordStep(admin, '12-ai-usage.png', 'AI usage of the demo tenant', [
      `Month ${usage.month}: ${usage.totals.calls} calls, ${usage.totals.tokens} tokens, cost ${usage.totals.costUsd === null ? 'unknown (no priced call)' : `$${usage.totals.costUsd.toFixed(4)}`}; record extraction ${extract?.calls ?? 0} calls, ${extract?.tokens ?? 0} tokens. Limit ${usage.limit.tokens} tokens (${usage.limit.source}).`,
    ]);
  });

  test('9. tenants A and B see none of the PDF source, its documents, review items or usage', async ({
    browser,
  }) => {
    const demoItemIds = evidence.decisions.map((d) => d.itemId);
    const demoRecordId = evidence.decisions.find((d) => d.recordId)?.recordId ?? '';
    const demoRunIds = new Set(
      (evidence.usage?.recent ?? []).map((c) => c.runId).filter((r): r is string => r !== null),
    );
    for (const [slug, origin] of Object.entries(TENANT_ORIGINS)) {
      const context = await browser.newContext({ viewport: VIEWPORT, baseURL: origin });
      const page = await context.newPage();
      const email = `admin@${slug}.local`;
      await signInApi(page.request, origin, email);
      const push = (description: string, status: number, outcome: string) =>
        evidence.isolation.push({ tenant: slug, description, status, outcome });

      const sources = await page.request.get('/api/v1/sources');
      expect(sources.status()).toBe(200);
      const own = (await sources.json()) as SourceView[];
      expect(own.some((s) => s.id === source.id)).toBe(false);
      push('GET /sources', sources.status(), `${own.length} own sources, not the demo's`);

      const items = await page.request.get('/api/v1/review-items?status=all&limit=100');
      expect(items.status()).toBe(200);
      const ownItems = ((await items.json()) as { items: ReviewItemView[] }).items;
      expect(
        ownItems.filter((i) => demoItemIds.includes(i.id) || i.source.id === source.id),
      ).toEqual([]);
      push(
        'GET /review-items?status=all',
        items.status(),
        `${ownItems.length} own items, none of the demo's`,
      );

      const usage = await page.request.get('/api/v1/ai/usage');
      expect(usage.status()).toBe(200);
      const ownCalls = ((await usage.json()) as UsageView).recent;
      expect(ownCalls.filter((c) => c.runId !== null && demoRunIds.has(c.runId))).toEqual([]);
      push(
        'GET /ai/usage',
        usage.status(),
        `${ownCalls.length} own calls, none of the demo's runs`,
      );

      const refused: [string, string][] = [
        [`GET /sources/${source.id}`, `/api/v1/sources/${source.id}`],
        [`GET /sources/${source.id}/documents`, `/api/v1/sources/${source.id}/documents`],
        [`GET /sources/${source.id}/runs`, `/api/v1/sources/${source.id}/runs`],
        ...demoItemIds.flatMap((id): [string, string][] => [
          [`GET /review-items/${id}`, `/api/v1/review-items/${id}`],
          [`GET /review-items/${id}/document`, `/api/v1/review-items/${id}/document`],
        ]),
        [
          `GET /entity-types/transaction/records/${demoRecordId}/lineage`,
          `/api/v1/entity-types/transaction/records/${demoRecordId}/lineage`,
        ],
      ];
      for (const [description, path] of refused) {
        const res = await page.request.get(path);
        expect(res.status(), `${slug}: ${description}`).toBe(404);
        push(description, res.status(), 'not found');
      }
      const decide = await page.request.post(
        `/api/v1/review-items/${demoItemIds[0] ?? ''}/reject`,
        {
          data: { reason: 'cross-tenant probe' },
        },
      );
      expect(decide.status(), `${slug}: reject a demo item`).toBe(404);
      push(`POST /review-items/${demoItemIds[0] ?? ''}/reject`, decide.status(), 'not found');

      if (slug === 'tenant-a') {
        // The API sign-in above set the session cookie this page shares.
        await open(page, origin, `/admin/review?status=all&sourceId=${source.id}`);
        await expect(page.getByTestId('signed-in-as')).toContainText(email);
        await expect(page.getByRole('heading', { name: 'Review queue' })).toBeVisible();
        await expect(page.locator('[data-testid^="review-item-"]')).toHaveCount(0);
        await recordStep(page, '13-tenant-a-review-queue.png', "Tenant A's review queue", [
          `Signed in as ${email} on ${origin}, the review queue filtered on the demo source's id lists nothing; the API answers 404 for the demo's source, documents, runs, review items, their documents and a record's lineage.`,
        ]);
      }
      await context.close();
    }
  });
});

async function viewerPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, baseURL: DEMO_ORIGIN });
  const page = await context.newPage();
  await signInBrowser(page, DEMO_ORIGIN, DEMO_VIEWER);
  return page;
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

function money(n: number | null): string {
  return n === null ? 'unknown' : `$${n.toFixed(4)}`;
}

function writeEvidence(): void {
  const date = evidence.startedAt.slice(0, 10);
  const passed = evidence.failures.length === 0;
  const run = evidence.seedRun;
  const queued = run ? Number(run.metadata['queued'] ?? 0) : 0;
  const usage = evidence.usage;
  const fake = evidence.provider === 'fake';
  const count = (kind: Decision['kind']) =>
    evidence.decisions.filter((d) => d.kind === kind).length;
  const readme = `# Spec 03 gate evidence

Produced by \`pnpm gate:03\` (\`e2e/gate-03.spec.ts\`) on ${date} at ${evidence.startedAt}.

| | |
| --- | --- |
| Result | ${passed ? 'every step passed' : `FAILED: ${evidence.failures.join('; ')}`} |
| Commit | \`${gitHead()}\` (checkout at run time) |
| AI provider | \`${evidence.provider || '?'}\`, model \`${evidence.model || '?'}\` (the API's gateway, \`GET /ai/usage\`)${fake ? '; the recorded outputs of `packages/ai/fixtures`, no model was called' : '; a real model read the statements'} |
| Calls this month by model | ${usage ? usage.byModel.map((m) => `\`${m.key}\` ${m.calls} calls, ${m.tokens} tokens, ${money(m.costUsd)}`).join('; ') : 'not read'} |
| Environment | local docker compose (Postgres 16, Redis 7, MinIO) with the API, web app and worker started from source by Playwright (\`AI_PROVIDER\` from \`E2E_AI_PROVIDER\`); tenant \`demo\` from \`pnpm demo:seed\`; Chromium ${VIEWPORT.width}x${VIEWPORT.height} |
| Hosts | demo \`${DEMO_ORIGIN}\`, tenant A \`${TENANT_ORIGINS['tenant-a']}\`, tenant B \`${TENANT_ORIGINS['tenant-b']}\` |
| Scenario | docs/specs/03-unstructured-ingestion.md, section 2 |

## Counts

| | |
| --- | --- |
| Documents (raw records) on \`${SOURCE_NAME}\` | ${evidence.documents.length}: ${evidence.documents.map((d) => `${d.fileName} (${d.pageCount ?? '?'} pages, ${d.pagesWithText ?? '?'} with text)`).join(', ')} |
| Seed's upload run | ${run ? `\`${run.id}\`: ${run.status}, fetched ${run.fetched}, **written ${run.written}**, merged ${run.merged}, **queued ${queued}**, rejected ${run.rejected}` : 'not read'} |
| Re-upload of the same three files | ${evidence.reupload || 'not run'} |
| Preview on ${SCANNED} | ${evidence.preview || 'not run'} |
| Review items pending before the decisions | ${evidence.pendingBefore} |
| Decisions | **${count('corrected')} corrected and approved, ${count('approved')} approved as extracted, ${count('rejected')} rejected** |
| Review items pending after | ${evidence.pendingAfter} |
| Typed \`transaction\` records | ${evidence.recordsBefore} before the decisions, ${evidence.recordsAfter} after |
| Overview KPI "Records" (Viewer) | ${evidence.overviewRecords || 'not read'} |
| AI usage, month ${usage?.month ?? '?'} | ${usage ? `${usage.totals.calls} calls, ${usage.totals.inputTokens} input and ${usage.totals.outputTokens} output tokens, cost ${money(usage.totals.costUsd)}${usage.totals.unpricedCalls > 0 ? ` (${usage.totals.unpricedCalls} unpriced)` : ''}` : 'not read'} |

${fake ? `With the fake provider the counts are exact on a fresh seed: the printed statements' 48 rows (confidence 0.97) are written, the scanned statement's six rows (0.9, and ${SMUDGED} at 0.55) wait for review under the demo threshold of ${THRESHOLD}.` : `With a real provider the model decides the confidences, so the gate asserts at least one record written and at least two items queued rather than exact counts; a text-only provider (Groq) holds every candidate of a document with unreadable (scanned) pages for review (R3.8b).`}

## Decisions

| Decision | Item | Reference | Document | Extracted confidence | Detail | Record | Record confidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
${evidence.decisions.map((d) => `| ${d.kind} | \`${d.itemId}\` | ${d.reference} | ${d.file} | ${d.confidence} | ${d.detail} | ${d.recordId ? `\`${d.recordId}\`` : ''} | ${d.recordConfidence ?? ''} |`).join('\n')}

A record the parser wrote directly, with its lineage: ${evidence.writtenLineage || 'not read'}.

## Steps

${evidence.steps
  .map(
    (step, index) =>
      `${index + 1}. **${step.title}** ([${step.screenshot}](./${step.screenshot}))\n${step.notes.map((n) => `   - ${n}`).join('\n')}`,
  )
  .join('\n')}

## Isolation checks

| Tenant | Check | Status | Outcome |
| --- | --- | --- | --- |
${evidence.isolation.map((c) => `| ${c.tenant} | ${c.description} | ${c.status} | ${c.outcome} |`).join('\n')}

## Decisions a reviewer should know

- The statements were uploaded and parsed by \`pnpm demo:seed\` through the seed's equivalent of \`POST /sources/:id/files\` and the worker's own parse step, as the gate asks ("on the demo environment"); the gate uploads the same files again through the console to show the per-file results, and each is recognised by its content hash, so nothing new is stored.
- The seed uses the demo parser of \`fixtures/demo/pdf/ai-parser.json\` with the threshold raised from 0.8 to ${THRESHOLD}, so the scanned statement's rows are held for review and the queue is never empty.
- ${SMUDGED} is the corrected item when it is pending. When the model read its printed amount (the fake provider always does), the scripted correction transposes two digits, only to exercise the correction path; the record then carries confidence 1 as R3.21 requires.
- "Filterable by source like any other record" (section 2): the semantic layer has no source dimension yet, so the evidence for the dashboard is that the Overview's record count equals the typed record total, which includes the PDF records, and the lineage of a PDF record names its source, run, parser and file.
- The gate decides three items per run; on a used database (\`--keep-data\`) it needs two pending items, so a third run on the same seed needs a fresh environment.

A person reviews this folder and ticks **Gate 3 passed** in \`PROGRESS.md\`; the test never does.
`;
  writeFileSync(resolve(EVIDENCE_DIR, 'README.md'), readme);
}
