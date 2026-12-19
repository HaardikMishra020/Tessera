/**
 * Pure helpers shared by the configuration forms (Spec 09). Nothing here validates a document:
 * the server does that with the one schema of each kind; these only place its answers and keep
 * list editing tidy.
 */
import type { ApiIssue } from '@/components/admin/client-api';

/**
 * Issues keyed by their dotted path, for showing a message beside the input it names (R9.5). The
 * first message of a path wins; an issue with an empty path names the whole document and is left
 * to the summary.
 */
export function issuesByPath(issues: readonly ApiIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    if (!issue.path) continue;
    out[issue.path] ??= issue.message;
  }
  return out;
}

/** The message for `path`, or for any path under it when `within` is set (a fieldset's issues). */
export function errorAt(
  errors: Readonly<Record<string, string>>,
  path: string,
  within = false,
): string | undefined {
  if (errors[path]) return errors[path];
  if (!within) return undefined;
  const prefix = `${path}.`;
  const key = Object.keys(errors).find((k) => k.startsWith(prefix));
  return key ? errors[key] : undefined;
}

/** A copy of `items` with the item at `from` moved to `to`; out-of-range moves return a copy. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

/** A copy of `items` with the item at `index` replaced. */
export function replaceItem<T>(items: readonly T[], index: number, item: T): T[] {
  return items.map((existing, i) => (i === index ? item : existing));
}

/** A copy of `items` without the item at `index`. */
export function removeItem<T>(items: readonly T[], index: number): T[] {
  return items.filter((_, i) => i !== index);
}

/**
 * A copy of `doc` with `key` set to `value`, or removed when `value` is undefined or an empty
 * string, so an emptied optional input leaves no `""` behind for the schema to refuse.
 */
export function withOptional<T extends object>(doc: T, key: string, value: unknown): T {
  const next = { ...doc } as Record<string, unknown>;
  if (value === undefined || value === '') delete next[key];
  else next[key] = value;
  return next as T;
}

/** Splits a comma- or newline-separated list into trimmed, non-empty entries. */
export function splitList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
