/**
 * The widget registry (R1.33). Modules register widget types at startup through their manifest;
 * the page renderer looks types up by key; page validation uses the options schema and query
 * spec of each. A default registry serves the application; `createWidgetRegistry()` gives tests
 * an isolated one.
 */
import type { z } from 'zod';
import type { WidgetTypeDefinition } from './types';

const WIDGET_KEY = /^[a-z][a-z0-9_]*$/;

export class WidgetRegistryError extends Error {
  readonly code: 'unknown_widget_type' | 'duplicate_widget_type' | 'invalid_widget_key';
  readonly key: string;

  constructor(code: WidgetRegistryError['code'], key: string, message: string) {
    super(message);
    this.name = 'WidgetRegistryError';
    this.code = code;
    this.key = key;
  }
}

export class WidgetRegistry {
  private readonly types = new Map<string, WidgetTypeDefinition>();

  /** Registers a type; the same key twice is a programming error, so it throws. */
  register<TOptions>(definition: WidgetTypeDefinition<TOptions>): void {
    if (!WIDGET_KEY.test(definition.key)) {
      throw new WidgetRegistryError(
        'invalid_widget_key',
        definition.key,
        `Widget type key "${definition.key}" must be lower snake case starting with a letter`,
      );
    }
    if (this.types.has(definition.key)) {
      throw new WidgetRegistryError(
        'duplicate_widget_type',
        definition.key,
        `Widget type "${definition.key}" is already registered`,
      );
    }
    // Stored erased: callers get options typed through their own schema, not through the map.
    this.types.set(definition.key, definition as WidgetTypeDefinition);
  }

  registerAll(definitions: readonly WidgetTypeDefinition[]): void {
    for (const d of definitions) this.register(d);
  }

  has(key: string): boolean {
    return this.types.has(key);
  }

  get(key: string): WidgetTypeDefinition {
    const definition = this.types.get(key);
    if (!definition) {
      throw new WidgetRegistryError(
        'unknown_widget_type',
        key,
        `Widget type "${key}" is not registered`,
      );
    }
    return definition;
  }

  list(): WidgetTypeDefinition[] {
    return [...this.types.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  /** Options schemas by key, the shape `validateWidgetOptions` accepts. */
  optionSchemas(): Record<string, z.ZodType> {
    return Object.fromEntries(this.list().map((d) => [d.key, d.optionsSchema]));
  }
}

export function createWidgetRegistry(): WidgetRegistry {
  return new WidgetRegistry();
}

/** The application-wide registry the module manifests fill at startup. */
export const defaultWidgetRegistry = createWidgetRegistry();

export function registerWidgetType<TOptions>(definition: WidgetTypeDefinition<TOptions>): void {
  defaultWidgetRegistry.register(definition);
}

export function getWidgetType(key: string): WidgetTypeDefinition {
  return defaultWidgetRegistry.get(key);
}

export function listWidgetTypes(): WidgetTypeDefinition[] {
  return defaultWidgetRegistry.list();
}
