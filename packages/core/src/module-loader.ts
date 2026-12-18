import { InvariantError } from './errors';
import { assertValidModuleManifest, type ModuleManifest } from './module-manifest';

/**
 * Host-side module loading (ADR 0009). The host names modules in `TESSERA_MODULES`; each is a
 * package exporting `manifest` (or a default export). Dynamic import keeps the lint boundary
 * meaningful: no core file names a module, and dependency-cruiser sees no static edge.
 */
export function moduleNamesFromEnv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export type ModuleImporter = (name: string) => Promise<Record<string, unknown>>;

const defaultImporter: ModuleImporter = (name) => import(name) as Promise<Record<string, unknown>>;

export interface LoadedModule {
  packageName: string;
  manifest: ModuleManifest;
}

/**
 * Load and validate the named modules in order. A missing or invalid module fails loudly.
 * Hosts pass their own importer (`(name) => import(name)`) so that package names resolve from the
 * host's dependencies rather than from this package, which depends on no module.
 */
export async function loadModules(
  names: readonly string[],
  importer: ModuleImporter = defaultImporter,
): Promise<LoadedModule[]> {
  const loaded: LoadedModule[] = [];
  const seen = new Set<string>();
  for (const packageName of names) {
    let exported: Record<string, unknown>;
    try {
      exported = await importer(packageName);
    } catch (e) {
      throw new InvariantError(`Module "${packageName}" could not be loaded`, {
        cause: e instanceof Error ? e.message : String(e),
      });
    }
    const candidate = exported['manifest'] ?? exported['default'];
    if (!candidate || typeof candidate !== 'object') {
      throw new InvariantError(`Module "${packageName}" exports no manifest`);
    }
    const manifest = candidate as ModuleManifest;
    assertValidModuleManifest(manifest);
    if (seen.has(manifest.key)) {
      throw new InvariantError(`Module key "${manifest.key}" is provided by two packages`);
    }
    seen.add(manifest.key);
    loaded.push({ packageName, manifest });
  }
  return loaded;
}
