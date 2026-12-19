/**
 * The letters in the portal's logo slot until tenant branding exists (Spec 10, R10.18): the first
 * letter of the first two words of the name, upper case, or the first two letters of a one-word
 * name.
 */
export function nameInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word.length > 0);
  const [first, second] = words;
  if (!first) return '?';
  const letters = second
    ? `${[...first][0] ?? ''}${[...second][0] ?? ''}`
    : [...first].slice(0, 2).join('');
  return letters.toLocaleUpperCase();
}
