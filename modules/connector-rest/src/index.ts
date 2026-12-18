/**
 * @tessera/connector-rest: the generic REST API connector (Spec 02, R2.13). The manifest
 * contributes one connector definition; the host loads it by package name (ADR 0009). The module
 * imports packages only, never apps or other modules (docs/adr/0003).
 */
import { assertValidModuleManifest, type ModuleManifest } from '@tessera/core';
import type { ConnectorDefinition } from '@tessera/connector-sdk';
import { createRestConnector } from './connector';
import type { RestConfig } from './config';

export {
  REST_SECRET_FIELDS,
  restAuthSchema,
  restConfigSchema,
  restIncrementalSchema,
  restPaginationSchema,
  type RestAuth,
  type RestConfig,
  type RestConfigInput,
  type RestIncremental,
  type RestPagination,
} from './config';
export {
  REST_CONNECTOR_KEY,
  RestConnectorError,
  buildRequest,
  createRestConnector,
  initialPlan,
  type FetchImpl,
  type RestCheckpoint,
  type RestConnectorErrorCode,
  type RestConnectorOptions,
} from './connector';
export { isRootPath, pathSegments, valueAtPath, type ScalarValue } from './path';

/** The production definition, bound to the global fetch. */
export const restConnector: ConnectorDefinition<RestConfig> = createRestConnector();

export type RestManifest = ModuleManifest<never, never, never, ConnectorDefinition<RestConfig>>;

export const manifest: RestManifest = {
  key: 'connector_rest',
  name: 'REST API connector',
  version: '0.1.0',
  // Platform module: enabled for every tenant, never disabled (Spec 06, R6.1).
  platform: true,
  connectors: [restConnector],
};

assertValidModuleManifest(manifest);
