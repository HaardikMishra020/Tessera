/**
 * Pure helpers for the menu, filter set and FX rate forms (Spec 09, R9.14 to R9.16). The forms
 * read documents that may have come from the JSON tab, so every reader here tolerates a missing
 * or mistyped member and leaves validation to the server's schema.
 */

/** A picker choice: the stored value and what the person reads. */
export interface PickerOption {
  value: string;
  label: string;
}

/** A menu item as the form edits it; members the form has no input for are carried along. */
export interface MenuItemDraft {
  label?: string;
  pageKey?: string;
  permission?: string;
  icon?: string;
  children?: MenuItemDraft[];
  [member: string]: unknown;
}

export interface MenuDraft {
  kind?: string;
  key?: string;
  items?: MenuItemDraft[];
  [member: string]: unknown;
}

export interface PageFilterDraft {
  dimension?: string;
  type?: string;
  label?: string;
  default?: unknown;
  [member: string]: unknown;
}

export interface FilterSetDraft {
  kind?: string;
  key?: string;
  name?: string;
  filters?: PageFilterDraft[];
  [member: string]: unknown;
}

export interface FxRateDraft {
  currency?: string;
  validFrom?: string;
  rate?: string;
  [member: string]: unknown;
}

export interface FxRatesDraft {
  kind?: string;
  key?: string;
  name?: string;
  baseCurrency?: string;
  rates?: FxRateDraft[];
  [member: string]: unknown;
}

/** The filter types a page filter accepts, in the order the form offers them. */
export const FILTER_TYPES: readonly PickerOption[] = [
  { value: 'in', label: 'Any of (in)' },
  { value: 'eq', label: 'Equals (eq)' },
  { value: 'between', label: 'Between' },
  { value: 'date_range', label: 'Date range' },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The records of `value` when it is an array, else an empty list (a document from the JSON tab). */
export function recordsOf<T extends Record<string, unknown>>(value: unknown): T[] {
  return Array.isArray(value) ? value.filter(isRecord).map((v) => v as T) : [];
}

/** A string member, or `undefined` when it is missing or not a string. */
export function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Whether any child of the item has children of its own, which the form does not edit. */
export function hasDeeperItems(item: MenuItemDraft): boolean {
  return recordsOf<MenuItemDraft>(item.children).some(
    (child) => recordsOf(child.children).length > 0,
  );
}

/**
 * The text a default value shows as. A string is shown as typed unless it would read back as
 * other JSON (`"12"`, `"true"`), in which case it is shown quoted, so the round trip keeps it a
 * string. Anything else is shown as JSON.
 */
export function formatDefaultValue(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') {
    if (value === '') return '""';
    try {
      JSON.parse(value);
      return JSON.stringify(value);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value);
}

/**
 * The default value a person typed: empty is no default, valid JSON is that value (a list, a
 * number, a quoted string) and anything else is the text itself.
 */
export function parseDefaultValue(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return text;
  }
}

/**
 * A new rate row. It repeats the previous row's valid-from date, since a table usually adds
 * several currencies from the same day, and leaves currency and rate for the person to type.
 */
export function newRateRow(rows: readonly FxRateDraft[], today: string): FxRateDraft {
  const previous = rows.at(-1);
  return { currency: '', validFrom: stringOf(previous?.validFrom) ?? today, rate: '' };
}

/** Today's date as `YYYY-MM-DD` in UTC, the shape a rate's valid-from date takes. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Picker options for configuration objects listed by the API (`{ key, name }`), sorted by name. */
export function keyedOptions(
  rows: readonly { key: string; name?: string | null }[],
): PickerOption[] {
  return rows
    .map((r) => ({
      value: r.key,
      label: r.name && r.name !== r.key ? `${r.name} (${r.key})` : r.key,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Picker options for semantic definitions (`{ key, definition: { name } }`), whose name sits
 * inside the stored definition.
 */
export function definitionOptions(
  rows: readonly { key: string; definition: unknown }[],
): PickerOption[] {
  return keyedOptions(
    rows.map((r) => ({
      key: r.key,
      name: isRecord(r.definition) ? (stringOf(r.definition['name']) ?? null) : null,
    })),
  );
}
