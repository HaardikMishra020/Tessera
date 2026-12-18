'use client';

/**
 * The widget registry the portal renders with. The six core types are registered once per
 * browser session; a module's types will be added here when module manifests are loaded by the
 * host (Spec 06). `apps/` may not import `modules/` (R1.5), so the types come straight from
 * `@tessera/widgets`, the package the core module itself registers from.
 */
import {
  CORE_WIDGET_TYPES,
  defaultWidgetRegistry,
  type WidgetRegistry,
  type WidgetTypeDefinition,
} from '@tessera/widgets';

export function portalWidgetRegistry(
  types: readonly WidgetTypeDefinition[] = CORE_WIDGET_TYPES,
): WidgetRegistry {
  // Idempotent so fast refresh and repeated mounts never hit the duplicate-key error.
  for (const type of types) {
    if (!defaultWidgetRegistry.has(type.key)) defaultWidgetRegistry.register(type);
  }
  return defaultWidgetRegistry;
}
