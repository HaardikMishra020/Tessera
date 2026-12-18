import { ConnectorRegistry, isConnectorDefinition } from '@tessera/connector-sdk';
import { loadModules, moduleNamesFromEnv } from '@tessera/core';

/**
 * Load the modules named in `TESSERA_MODULES` (ADR 0009) and register their connectors, exactly
 * as the API does at its start. An empty list is allowed, with a warning: a worker with no
 * connectors still parses uploads and drains the outbox.
 */
export async function loadConnectorRegistry(
  env: NodeJS.ProcessEnv,
  log: (line: string) => void,
): Promise<ConnectorRegistry> {
  const registry = new ConnectorRegistry();
  const names = moduleNamesFromEnv(env['TESSERA_MODULES']);
  if (names.length === 0) {
    log('TESSERA_MODULES is empty: no connector modules loaded');
    return registry;
  }
  // The importer lives in the host so package names resolve from the host's dependencies (ADR 0009).
  for (const { manifest } of await loadModules(names, (name) => import(name))) {
    for (const contribution of manifest.connectors ?? []) {
      if (!isConnectorDefinition(contribution))
        throw new Error(
          `Module "${manifest.key}" lists connector "${contribution.key}" without a connector definition`,
        );
      registry.register(contribution);
    }
  }
  log(
    `connectors: ${
      registry
        .list()
        .map((c) => c.key)
        .join(', ') || 'none'
    }`,
  );
  return registry;
}
