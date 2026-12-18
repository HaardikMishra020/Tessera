import { extractText, getDocumentProxy } from 'unpdf';
import { ValidationError } from '@tessera/core';

export interface PdfText {
  pageCount: number;
  /** Text per page, in order; an empty string for a page with no extractable text. */
  pages: string[];
  /** 1-based pages with no extractable text (scans): a provider without native PDF never sees them. */
  unreadablePages: number[];
}

/** Page text with `unpdf`, for providers that cannot read a PDF themselves (ADR 0010, item 2). */
export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
  let pages: string[];
  let pageCount: number;
  try {
    // unpdf may transfer the buffer to its worker; hand it a copy so the caller's bytes survive.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const result = await extractText(pdf, { mergePages: false });
    pages = result.text.map((t) => t.trim());
    pageCount = result.totalPages;
  } catch {
    throw new ValidationError('The document is not a readable PDF.');
  }
  const unreadablePages = pages.flatMap((t, i) => (t.length === 0 ? [i + 1] : []));
  return { pageCount, pages, unreadablePages };
}

/** The text sent to the model: one block per page behind a `--- page N ---` marker. */
export function pageMarkedText(text: PdfText): string {
  return text.pages
    .map((t, i) =>
      t.length > 0 ? `--- page ${i + 1} ---\n${t}` : `--- page ${i + 1} ---\n[no extractable text]`,
    )
    .join('\n\n');
}
