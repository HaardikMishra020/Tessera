import { randomUUID } from 'node:crypto';
import {
  S3ObjectStorage,
  s3OptionsFromEnv,
  type ConnectorDefinition,
  type ConnectorStream,
  type ConnectorTestResult,
  type FetchPage,
  type FileInspection,
  type ObjectStorage,
} from '@tessera/connector-sdk';
import { z } from 'zod';
import { inspectPdf, PDF_MAX_BYTES } from './inspect';

export const PDF_CONNECTOR_KEY = 'pdf';

/** A PDF source holds no connection settings: its files arrive by upload (R3.9). */
export const pdfConfigSchema = z.object({
  description: z
    .string()
    .max(500)
    .optional()
    .describe('What the documents of this source are, for the people who upload them'),
});

export type PdfConfig = z.output<typeof pdfConfigSchema>;

export interface PdfConnectorOptions {
  /** The store `test` probes; defaults to the S3-compatible store named in the environment. */
  storage?: () => ObjectStorage;
}

function oneLine(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return text.replace(/\s+/g, ' ').trim().replace(/\.$/, '') || 'unknown error';
}

/**
 * The `pdf` connector (Spec 03, R3.9 to R3.11). It fetches nothing: files reach its sources
 * through `POST /sources/:id/files`, which calls `files.inspect` for each one. `test` reports
 * whether object storage, where the files are kept, accepts and returns an object.
 */
export function createPdfConnector(
  options: PdfConnectorOptions = {},
): ConnectorDefinition<PdfConfig> {
  let store: ObjectStorage | null = null;
  const storage = (): ObjectStorage => {
    store ??= options.storage ? options.storage() : new S3ObjectStorage(s3OptionsFromEnv());
    return store;
  };

  return {
    key: PDF_CONNECTOR_KEY,
    name: 'PDF documents',
    description:
      'Receives PDF files by upload; each distinct file becomes one raw record for a parser to read.',
    configSchema: pdfConfigSchema,
    secretFields: [],

    async test(): Promise<ConnectorTestResult> {
      const key = `connector-pdf/probe/${randomUUID()}`;
      try {
        const s = storage();
        await s.put(key, new TextEncoder().encode('probe'), 'text/plain');
        await s.get(key);
        await s.delete(key);
        return { ok: true, message: 'Object storage is reachable; PDF files can be uploaded.' };
      } catch (e) {
        return { ok: false, message: `Object storage is not reachable: ${oneLine(e)}.` };
      }
    },

    async discoverStreams(): Promise<ConnectorStream[]> {
      return [{ key: 'default', name: 'Uploaded files' }];
    },

    // Nothing to pull: every file already became a raw record when it was uploaded.
    async *fetch(): AsyncIterable<FetchPage> {
      yield* [];
    },

    files: {
      extensions: ['.pdf'],
      maxBytes: PDF_MAX_BYTES,
      async inspect(file): Promise<FileInspection> {
        const result = await inspectPdf(file.bytes);
        if (!result.ok) return result;
        return { ok: true, contentType: 'application/pdf', summary: { ...result.summary } };
      },
    },
  };
}
