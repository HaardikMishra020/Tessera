/**
 * Which widget types the web app offers a tenant (Spec 06, R6.2; ADR 0011). The registry holds the
 * core types plus every type of the modules in the generated module index; the API's
 * `GET /modules/enabled` names the keys that belong only to modules the tenant has not enabled,
 * and the builder palette and the portal renderer leave those out.
 */
import type { ModuleWebManifest, WidgetTypeDefinition } from '@tessera/widgets';

/**
 * The core types followed by each module's types in module order. A key already taken (a core
 * type, or an earlier module's) is kept as it was, as the API's validator does.
 */
export function combineWidgetTypes(
  core: readonly WidgetTypeDefinition[],
  modules: readonly ModuleWebManifest[],
): WidgetTypeDefinition[] {
  const combined = [...core];
  const seen = new Set(core.map((t) => t.key));
  for (const manifest of modules) {
    for (const type of manifest.widgetTypes ?? []) {
      if (seen.has(type.key)) continue;
      seen.add(type.key);
      combined.push(type);
    }
  }
  return combined;
}

/** The types a tenant may use: every registered type except the hidden keys. */
export function availableWidgetTypes<T extends { key: string }>(
  types: readonly T[],
  hidden: ReadonlySet<string>,
): T[] {
  return types.filter((type) => !hidden.has(type.key));
}

/** The keys of every module widget type, hidden as a whole when the tenant's modules are unknown. */
export function moduleWidgetTypeKeys(modules: readonly ModuleWebManifest[]): string[] {
  return modules.flatMap((m) => (m.widgetTypes ?? []).map((t) => t.key));
}

/** The body of `GET /modules/enabled` that the web app reads. */
export interface EnabledModulesBody {
  modules: { key: string; name: string; version: string; platform: boolean }[];
  hidden: { widgetTypes: string[] };
}
