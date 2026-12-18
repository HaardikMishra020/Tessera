/** The `key` of a configuration document being created, if it has one, for the URL it is saved under. */
export function keyOf(document: unknown): string | null {
  if (!document || typeof document !== 'object') return null;
  const key = (document as { key?: unknown }).key;
  return typeof key === 'string' && key.length > 0 ? key : null;
}
