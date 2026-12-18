/**
 * @tessera/connector-pdf: the PDF document connector (Spec 03, R3.9 to R3.12). The manifest
 * contributes one connector definition with the file capability; the host loads it by package
 * name (ADR 0009). The module imports packages only, never apps or other modules (docs/adr/0003).
 */
import { assertValidModuleManifest, type ModuleManifest } from '@tessera/core';
import type { ConnectorDefinition } from '@tessera/connector-sdk';
import { createPdfConnector, type PdfConfig } from './connector';

export {
  createPdfConnector,
  PDF_CONNECTOR_KEY,
  pdfConfigSchema,
  type PdfConfig,
  type PdfConnectorOptions,
} from './connector';
export {
  inspectPdf,
  PDF_MAX_BYTES,
  PDF_MAX_PAGES,
  PDF_PREVIEW_CHARS,
  type PdfInspection,
  type PdfSummary,
} from './inspect';

/** The production definition; object storage comes from the environment when `test` first runs. */
export const pdfConnector: ConnectorDefinition<PdfConfig> = createPdfConnector();

export type PdfManifest = ModuleManifest<never, never, never, ConnectorDefinition<PdfConfig>>;

export const manifest: PdfManifest = {
  key: 'connector_pdf',
  name: 'PDF connector',
  version: '0.1.0',
  // Platform module: enabled for every tenant, never disabled (Spec 06, R6.1).
  platform: true,
  connectors: [pdfConnector],
};

assertValidModuleManifest(manifest);
