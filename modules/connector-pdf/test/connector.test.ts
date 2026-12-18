import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createConnectorRegistry,
  isConnectorDefinition,
  MemoryObjectStorage,
  type FetchPage,
  type ObjectStorage,
} from '@tessera/connector-sdk';
import { validateModuleManifest } from '@tessera/core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  createPdfConnector,
  inspectPdf,
  manifest,
  PDF_CONNECTOR_KEY,
  PDF_MAX_BYTES,
  PDF_MAX_PAGES,
  PDF_PREVIEW_CHARS,
  pdfConfigSchema,
} from '../src/index';

const FIXTURES = resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo', 'pdf');
const fixture = async (name: string): Promise<Uint8Array> =>
  new Uint8Array(await readFile(resolve(FIXTURES, name)));

async function pdfWith(pages: number, text?: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([200, 200]);
    if (text) page.drawText(text, { x: 10, y: 100, size: 10, font });
  }
  return doc.save();
}

describe('inspectPdf (R3.10, R3.11)', () => {
  it('reads the one-page statement: page count and a text preview of its table', async () => {
    const result = await inspectPdf(await fixture('statement-2026-11.pdf'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary).toMatchObject({ pageCount: 1, pagesWithText: 1, imageCount: 0 });
    expect(result.summary.textPreview).toContain('Opening balance');
    expect(result.summary.textPreview).toMatch(/2026-11-\d\d\s+ST-1101/);
  });

  it('reads both pages of the two-page statement and cuts the preview at the limit', async () => {
    const result = await inspectPdf(await fixture('statement-2026-10.pdf'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.pageCount).toBe(2);
    expect(result.summary.pagesWithText).toBe(2);
    expect(result.summary.textLength).toBeGreaterThan(PDF_PREVIEW_CHARS);
    expect(result.summary.textPreview).toHaveLength(PDF_PREVIEW_CHARS);
    expect(result.summary.textPreview.startsWith('Harbourline Demo Bank')).toBe(true);
  });

  it('accepts the scanned statement for its image although it has no text layer', async () => {
    const result = await inspectPdf(await fixture('statement-2026-09-scanned.pdf'));
    expect(result).toEqual({
      ok: true,
      summary: { pageCount: 1, pagesWithText: 0, textLength: 0, imageCount: 1, textPreview: '' },
    });
  });

  it('refuses bytes that are not a PDF', async () => {
    expect(await inspectPdf(new TextEncoder().encode('date,amount\n2026-11-01,3\n'))).toEqual({
      ok: false,
      reason: 'The file is not a readable PDF.',
    });
  });

  it('refuses a damaged PDF', async () => {
    const bytes = await fixture('statement-2026-11.pdf');
    expect(await inspectPdf(bytes.subarray(0, 300))).toEqual({
      ok: false,
      reason: 'The file is not a readable PDF.',
    });
  });

  it('refuses a document with no text and no images', async () => {
    expect(await inspectPdf(await pdfWith(2))).toEqual({
      ok: false,
      reason: 'The file has no extractable text and no images.',
    });
  });

  it(`refuses a document of more than ${PDF_MAX_PAGES} pages`, async () => {
    expect(await inspectPdf(await pdfWith(PDF_MAX_PAGES + 1, 'x'))).toEqual({
      ok: false,
      reason: `The file has ${PDF_MAX_PAGES + 1} pages; the limit is ${PDF_MAX_PAGES}.`,
    });
  });

  it('leaves the caller’s bytes usable', async () => {
    const bytes = await fixture('statement-2026-11.pdf');
    await inspectPdf(bytes);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect((await inspectPdf(bytes)).ok).toBe(true);
  });
});

describe('pdf connector (R3.9)', () => {
  it('is contributed by a valid manifest and registers under "pdf"', () => {
    expect(validateModuleManifest(manifest)).toEqual([]);
    const [connector] = manifest.connectors ?? [];
    expect(connector && isConnectorDefinition(connector)).toBe(true);
    const registry = createConnectorRegistry();
    if (connector) registry.register(connector);
    expect(registry.get(PDF_CONNECTOR_KEY).files).toMatchObject({
      extensions: ['.pdf'],
      maxBytes: PDF_MAX_BYTES,
    });
  });

  it('accepts an empty configuration or a description', () => {
    expect(pdfConfigSchema.parse({})).toEqual({});
    expect(pdfConfigSchema.parse({ description: 'Monthly statements' })).toEqual({
      description: 'Monthly statements',
    });
    expect(pdfConfigSchema.safeParse({ description: 'x'.repeat(501) }).success).toBe(false);
  });

  it('fetches nothing: files arrive by upload', async () => {
    const pages: FetchPage[] = [];
    for await (const page of createPdfConnector().fetch({}, 'default', null)) pages.push(page);
    expect(pages).toEqual([]);
  });

  it('reports object storage reachability in one sentence and leaves no probe behind', async () => {
    const storage = new MemoryObjectStorage();
    const result = await createPdfConnector({ storage: () => storage }).test({});
    expect(result).toEqual({
      ok: true,
      message: 'Object storage is reachable; PDF files can be uploaded.',
    });
    expect(storage.objects.size).toBe(0);
  });

  it('reports an unreachable store without throwing', async () => {
    const broken: ObjectStorage = {
      put: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:9000')),
      get: () => Promise.reject(new Error('unreachable')),
      delete: () => Promise.reject(new Error('unreachable')),
    };
    expect(await createPdfConnector({ storage: () => broken }).test({})).toEqual({
      ok: false,
      message: 'Object storage is not reachable: connect ECONNREFUSED 127.0.0.1:9000.',
    });
  });

  it('inspects a file into a summary with the PDF content type', async () => {
    const connector = createPdfConnector();
    const result = await connector.files?.inspect({
      name: 'statement-2026-11.pdf',
      contentType: 'application/pdf',
      bytes: await fixture('statement-2026-11.pdf'),
    });
    expect(result).toMatchObject({ ok: true, contentType: 'application/pdf' });
  });
});
