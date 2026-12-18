/**
 * @tessera/connector-google-sheets: the Google Sheets link connector (Spec 02, R2.12). The
 * manifest contributes one connector definition; the host loads it by package name (ADR 0009).
 * The module imports packages only, never apps or other modules (docs/adr/0003).
 */
import { assertValidModuleManifest, type ModuleManifest } from '@tessera/core';
import type { ConnectorDefinition } from '@tessera/connector-sdk';
import { createGoogleSheetsConnector, type GoogleSheetsConfig } from './connector';

export {
  GOOGLE_SHEETS_CONNECTOR_KEY,
  GOOGLE_SHEETS_PAGE_SIZE,
  GoogleSheetsConnectorError,
  createGoogleSheetsConnector,
  downloadSheetCsv,
  googleSheetsConfigSchema,
  pageRows,
  resolveExportUrl,
  resolveGid,
  type FetchImpl,
  type GoogleSheetsConfig,
  type GoogleSheetsConfigInput,
  type GoogleSheetsConnectorOptions,
  type SheetDownload,
  type SheetDownloadFailure,
} from './connector';
export {
  DEFAULT_GID,
  exportUrl,
  isSpreadsheetLink,
  parseSpreadsheetLink,
  type SpreadsheetLink,
} from './link';

/** The production definition, bound to the global fetch. */
export const googleSheetsConnector: ConnectorDefinition<GoogleSheetsConfig> =
  createGoogleSheetsConnector();

export type GoogleSheetsManifest = ModuleManifest<
  never,
  never,
  never,
  ConnectorDefinition<GoogleSheetsConfig>
>;

export const manifest: GoogleSheetsManifest = {
  key: 'connector_google_sheets',
  name: 'Google Sheets connector',
  version: '0.1.0',
  // Platform module: enabled for every tenant, never disabled (Spec 06, R6.1).
  platform: true,
  connectors: [googleSheetsConnector],
};

assertValidModuleManifest(manifest);
