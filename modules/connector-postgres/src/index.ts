/**
 * @tessera/connector-postgres: the PostgreSQL database connector module (Spec 02, T2.7). It
 * contributes one connector definition through a module manifest that the host loads from
 * `TESSERA_MODULES` (docs/adr/0009). The module imports packages only, never apps or other
 * modules (docs/adr/0003).
 */
import type { ConnectorDefinition } from '@tessera/connector-sdk';
import type { ModuleContribution, ModuleManifest } from '@tessera/core';
import { postgresConnector } from './connector';

export {
  postgresCheckpointSchema,
  postgresConfigSchema,
  readCheckpoint,
  type PostgresCheckpoint,
  type PostgresConnectorConfig,
  type PostgresConnectorConfigInput,
} from './config';
export { POSTGRES_CONNECTOR_KEY, postgresConnector } from './connector';

export type PostgresConnectorManifest = ModuleManifest<
  ModuleContribution,
  ModuleContribution,
  ModuleContribution,
  ConnectorDefinition
>;

export const manifest: PostgresConnectorManifest = {
  key: 'connector_postgres',
  name: 'PostgreSQL connector',
  version: '0.1.0',
  // Platform module: enabled for every tenant, never disabled (Spec 06, R6.1).
  platform: true,
  connectors: [postgresConnector],
  // Sources are managed under the core permission `sources.manage`; nothing to add.
  permissions: [],
};
