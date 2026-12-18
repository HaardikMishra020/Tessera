import { Global, Inject, Module, type OnModuleInit } from '@nestjs/common';
import { ConnectorRegistry, isConnectorDefinition } from '@tessera/connector-sdk';
import { SecretBox, type LoadedModule } from '@tessera/core';
import { LOADED_MODULES } from '../tenant-modules/module-registry.module';

export const CONNECTOR_REGISTRY = Symbol('CONNECTOR_REGISTRY');
export const SECRET_BOX = Symbol('SECRET_BOX');

/**
 * Register the connectors of the modules this process loaded from `TESSERA_MODULES` (ADR 0009,
 * loaded once by ModuleRegistryModule). An empty list is allowed, with a warning: tests and a bare
 * host run with no connectors rather than fail. Returns the connector keys registered, for the
 * startup log. Which tenant may use which connector is decided per request (Spec 06, R6.2).
 */
export function registerConnectors(
  registry: ConnectorRegistry,
  loaded: readonly LoadedModule[],
  log: (line: string) => void = (line) => console.warn(`[@tessera/api] ${line}`),
): string[] {
  if (loaded.length === 0) {
    log('TESSERA_MODULES is empty: no connector modules loaded');
    return [];
  }
  const registered: string[] = [];
  for (const { manifest } of loaded) {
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
  constructor(
    @Inject(CONNECTOR_REGISTRY) private readonly registry: ConnectorRegistry,
    @Inject(LOADED_MODULES) private readonly loaded: LoadedModule[],
  ) {}

  onModuleInit(): void {
    const keys = registerConnectors(this.registry, this.loaded);
    if (keys.length > 0) console.log(`[@tessera/api] connectors: ${keys.join(', ')}`);
  }
}
