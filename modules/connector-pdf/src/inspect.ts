import { extractText, getDocumentProxy, inspectPages } from 'unpdf';

/** Largest accepted file (R3.9). */
export const PDF_MAX_BYTES = 32 * 1024 * 1024;
/** Most pages one document may have (R3.11). */
export const PDF_MAX_PAGES = 600;
/** Characters of extracted text kept in the raw record's preview (R3.10). */
export const PDF_PREVIEW_CHARS = 2000;

/** What local extraction learns about one PDF; part of the raw record payload. */
export interface PdfSummary {
  pageCount: number;
  /** Pages with at least one visible or invisible text character. */
  pagesWithText: number;
  /** Characters of text across all pages, whitespace excluded. */
  textLength: number;
  /** Images painted across all pages. */
  imageCount: number;
  /** The first characters of the text layer, pages separated by a blank line; empty for a scan. */
  textPreview: string;
}

export type PdfInspection = { ok: true; summary: PdfSummary } | { ok: false; reason: string };

const PDF_MAGIC = '%PDF-';

/** The header may follow a little leading junk; readers accept it within the first kilobyte. */
function hasPdfHeader(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  return head.includes(PDF_MAGIC);
}

function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * Reads a PDF locally with `unpdf` (R3.10, R3.11): page count, text preview, and whether there is
 * any content at all. Returns a one-sentence reason instead of throwing when the file is refused.
 */
export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  if (!hasPdfHeader(bytes)) return { ok: false, reason: 'The file is not a readable PDF.' };
  // pdf.js takes ownership of the buffer it is given; hand it a copy so the caller's bytes survive.
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    return {
      ok: false,
      reason:
        name === 'PasswordException'
          ? 'The file is a password-protected PDF and cannot be read.'
          : 'The file is not a readable PDF.',
    };
  }
  try {
    const pageCount = pdf.numPages;
    if (pageCount > PDF_MAX_PAGES)
      return {
        ok: false,
        reason: `The file has ${pageCount} pages; the limit is ${PDF_MAX_PAGES}.`,
      };
    const { pages } = await inspectPages(pdf);
    const textLength = pages.reduce((n, p) => n + p.textLength, 0);
    const imageCount = pages.reduce((n, p) => n + p.imageCount, 0);
    if (textLength === 0 && imageCount === 0)
      return { ok: false, reason: 'The file has no extractable text and no images.' };
    let textPreview = '';
    if (textLength > 0) {
      const { text } = await extractText(pdf, { mergePages: false });
      textPreview = text
        .map(tidy)
        .filter((t) => t !== '')
        .join('\n\n')
        .slice(0, PDF_PREVIEW_CHARS);
    }
    return {
      ok: true,
      summary: {
        pageCount,
        pagesWithText: pages.filter((p) => p.textLength > 0).length,
        textLength,
        imageCount,
        textPreview,
      },
    };
  } catch {
    return { ok: false, reason: 'The file is not a readable PDF.' };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
