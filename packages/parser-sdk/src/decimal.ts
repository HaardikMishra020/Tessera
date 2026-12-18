/**
 * Decimal strings, never floats: money and quantity amounts round-trip through JSON and Postgres
 * numeric without drift. Canonical form: optional '-', digits, optional '.' and digits, no leading
 * zeros except a single one before the point, no trailing zeros after it.
 */
const CANONICAL = /^-?(0|[1-9]\d*)(\.\d*[1-9])?$/;

export function isCanonicalDecimal(s: string): boolean {
  return CANONICAL.test(s);
}

export function canonicalDecimal(sign: string, intPart: string, fracPart: string): string {
  const int = intPart.replace(/^0+(?=\d)/, '') || '0';
  const frac = fracPart.replace(/0+$/, '');
  const out = frac ? `${int}.${frac}` : int;
  return out === '0' ? '0' : `${sign}${out}`;
}

export interface NumberLocale {
  decimal: '.' | ',';
  /** Explicit thousands separator; defaults to the one that is not the decimal mark, plus spaces. */
  thousands?: ',' | '.' | ' ' | "'" | '' | undefined;
}

/**
 * Parse a human-written number ("1 234,50", "1,234.50", "(12.00)", "-3", "12%") into a canonical
 * decimal string. Returns null when the text is not a number in the given locale.
 */
export function parseDecimal(
  input: string,
  locale: NumberLocale = { decimal: '.' },
): string | null {
  let s = input.trim();
  if (s === '') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }
  // Currency symbols, codes, percent signs and other non-numeric decoration around the number.
  s = s
    .replace(/^[^\d.,'\s]+/, '')
    .replace(/[^\d.,'\s]+$/, '')
    .trim();
  const thousands = locale.thousands ?? (locale.decimal === '.' ? ',' : '.');
  const thousandsChars = new Set<string>([' ', ' ', ' ', ...(thousands ? [thousands] : [])]);
  let intPart = '';
  let fracPart = '';
  let seenDecimal = false;
  for (const ch of s) {
    if (ch >= '0' && ch <= '9') {
      if (seenDecimal) fracPart += ch;
      else intPart += ch;
    } else if (ch === locale.decimal && !seenDecimal) {
      seenDecimal = true;
    } else if (thousandsChars.has(ch) && !seenDecimal) {
      continue;
    } else {
      return null;
    }
  }
  if (intPart === '' && fracPart === '') return null;
  return canonicalDecimal(negative ? '-' : '', intPart || '0', fracPart);
}

export function isInteger(decimal: string): boolean {
  return /^-?\d+$/.test(decimal);
}
