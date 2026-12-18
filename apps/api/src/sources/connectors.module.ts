import { Global, Inject, Module, type OnModuleInit } from '@nestjs/common';
import { ConnectorRegistry, isConnectorDefinition } from '@tessera/connector-sdk';
import { loadModules, moduleNamesFromEnv, SecretBox } from '@tessera/core';

export const CONNECTOR_REGISTRY = Symbol('CONNECTOR_REGISTRY');
export const SECRET_BOX = Symbol('SECRET_BOX');

/**
 * Load the modules named in `TESSERA_MODULES` (ADR 0009) and register their connectors. An empty
 * list is allowed, with a warning: tests and a bare host run with no connectors rather than fail.
 * Returns the connector keys registered, for the startup log.
 */
export async function registerConnectorsFromEnv(
  registry: ConnectorRegistry,
  env: NodeJS.ProcessEnv = process.env,
  log: (line: string) => void = (line) => console.warn(`[@tessera/api] ${line}`),
): Promise<string[]> {
  const names = moduleNamesFromEnv(env['TESSERA_MODULES']);
  if (names.length === 0) {
    log('TESSERA_MODULES is empty: no connector modules loaded');
    return [];
  }
  const registered: string[] = [];
  // The importer lives in the host so package names resolve from the host's dependencies (ADR 0009).
  for (const { manifest } of await loadModules(names, (name) => import(name))) {
    for (const contribution of manifest.connectors ?? []) {
      if (!isConnectorDefinition(contribution))
        throw new Error(
          `Module "${manifest.key}" lists connector "${contribution.key}" without a connector definition`,
        );
      registry.register(contribution);
      registered.push(contribution.key);
    }
  }
  return registered;
}

/**
 * The connector registry and the secret box of this process. Tests override both providers: a
 * registry holding a fake connector, and a box over a throwaway key.
 */
@Global()
@Module({
  providers: [
    { provide: CONNECTOR_REGISTRY, useFactory: (): ConnectorRegistry => new ConnectorRegistry() },
    { provide: SECRET_BOX, useFactory: (): SecretBox => SecretBox.fromEnv() },
  ],
  exports: [CONNECTOR_REGISTRY, SECRET_BOX],
})
export class ConnectorsModule implements OnModuleInit {
  constructor(@Inject(CONNECTOR_REGISTRY) private readonly registry: ConnectorRegistry) {}

  async onModuleInit(): Promise<void> {
    const keys = await registerConnectorsFromEnv(this.registry);
    if (keys.length > 0) console.log(`[@tessera/api] connectors: ${keys.join(', ')}`);
  }
}
