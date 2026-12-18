'use client';

/**
 * The widget registry the portal and the builder render with: the six core types from
 * `@tessera/widgets` plus the types of the modules in the generated module index (Spec 06, R6.6;
 * ADR 0011). `apps/` may import a module only through that generated file. Which of these a tenant
 * may use is decided per request from `GET /modules/enabled` (see `widget-availability.tsx`).
 */
import {
  CORE_WIDGET_TYPES,
  defaultWidgetRegistry,
  type WidgetRegistry,
  type WidgetTypeDefinition,
} from '@tessera/widgets';
import { MODULE_WEB_MANIFESTS } from '@/generated/modules';
import { combineWidgetTypes } from '@/lib/portal/widget-types';

/** Every widget type this build knows: core first, then module types in module order. */
export const ALL_WIDGET_TYPES: readonly WidgetTypeDefinition[] = combineWidgetTypes(
  CORE_WIDGET_TYPES,
  MODULE_WEB_MANIFESTS,
);

export function portalWidgetRegistry(
  types: readonly WidgetTypeDefinition[] = ALL_WIDGET_TYPES,
): WidgetRegistry {
  // Idempotent so fast refresh and repeated mounts never hit the duplicate-key error.
  for (const type of types) {
    if (!defaultWidgetRegistry.has(type.key)) defaultWidgetRegistry.register(type);
  }
  return defaultWidgetRegistry;
}
