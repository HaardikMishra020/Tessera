import { TZDate, tz } from '@date-fns/tz';
import { isValid, parse as parseDate } from 'date-fns';
import type { Field, SemanticFieldType } from '@tessera/schemas';
import { isCanonicalDecimal, isInteger, parseDecimal, type NumberLocale } from './decimal';

/**
 * Normalisation per semantic field type (R1.16; docs/ARCHITECTURE.md "Semantic field types").
 * Input is whatever a parser produced: a string from a CSV cell, a number or object from an API,
 * an already-normalised value on replay. Output is the one JSON shape the record store and the
 * semantic compiler agree on (packages/semantic README, "Physical layout").
 */

export interface NormaliseLocale extends NumberLocale {
  dateFormat: string;
  timezone: string;
  currency?: string | undefined;
}

export const DEFAULT_LOCALE: NormaliseLocale = {
  decimal: '.',
  dateFormat: 'yyyy-MM-dd',
  timezone: 'UTC',
};

export type NormaliseResult = { ok: true; value: unknown } | { ok: false; error: string };

const ok = (value: unknown): NormaliseResult => ({ ok: true, value });
const fail = (error: string): NormaliseResult => ({ ok: false, error });

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'on', 't']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'off', 'f']);

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

function asDecimal(v: unknown, locale: NumberLocale): string | null {
  if (typeof v === 'number')
    return Number.isFinite(v) ? (parseDecimal(String(v), { decimal: '.' }) ?? null) : null;
  if (typeof v === 'string')
    return isCanonicalDecimal(v.trim()) ? v.trim() : parseDecimal(v, locale);
  return null;
}

function parseInstant(v: unknown, locale: NormaliseLocale): Date | null {
  if (v instanceof Date) return isValid(v) ? v : null;
  if (typeof v === 'number') return Number.isFinite(v) ? new Date(v) : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  // Already ISO 8601 with a zone or a full date-time: trust it.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const d = new Date(s);
    return isValid(d) ? d : null;
  }
  const parsed = parseDate(s, locale.dateFormat, new Date(2000, 0, 1), { in: tz(locale.timezone) });
  return isValid(parsed) ? new Date(parsed.getTime()) : null;
}

function normaliseDate(v: unknown, locale: NormaliseLocale): NormaliseResult {
  if (typeof v === 'string' && ISO_DATE.test(v.trim())) {
    const d = new Date(`${v.trim()}T00:00:00Z`);
    return isValid(d) && d.toISOString().startsWith(v.trim())
      ? ok(v.trim())
      : fail(`not a calendar date: ${v}`);
  }
  const d = parseInstant(v, locale);
  if (!d) return fail(`cannot parse date "${String(v)}" with format ${locale.dateFormat}`);
  const local = new TZDate(d, locale.timezone);
  const y = local.getFullYear();
  const m = String(local.getMonth() + 1).padStart(2, '0');
  const day = String(local.getDate()).padStart(2, '0');
  return ok(`${y}-${m}-${day}`);
}

function normaliseTimestamp(v: unknown, locale: NormaliseLocale): NormaliseResult {
  const d = parseInstant(v, locale);
  if (!d) return fail(`cannot parse timestamp "${String(v)}" with format ${locale.dateFormat}`);
  return ok(d.toISOString());
}

function normaliseMoney(v: unknown, field: Field, locale: NormaliseLocale): NormaliseResult {
  let amountInput: unknown = v;
  let currency: string | undefined = field.currency ?? locale.currency;
  if (typeof v === 'object' && v !== null && 'amount' in v) {
    const obj = v as { amount: unknown; currency?: unknown };
    amountInput = obj.amount;
    if (typeof obj.currency === 'string' && obj.currency) currency = obj.currency.toUpperCase();
  } else if (typeof v === 'string') {
    const code = /\b([A-Z]{3})\b/.exec(v.trim());
    if (code?.[1] && !field.currency) currency = code[1];
  }
  const amount = asDecimal(amountInput, locale);
  if (amount === null) return fail(`not an amount: ${String(amountInput)}`);
  if (!currency)
    return fail('money needs a currency: set one on the field, the tenant or the value');
  if (!/^[A-Z]{3}$/.test(currency)) return fail(`invalid currency ${currency}`);
  return ok({ amount, currency });
}

function normaliseQuantity(v: unknown, field: Field, locale: NormaliseLocale): NormaliseResult {
  let valueInput: unknown = v;
  let unit: string | undefined = field.unit;
  if (typeof v === 'object' && v !== null && 'value' in v) {
    const obj = v as { value: unknown; unit?: unknown };
    valueInput = obj.value;
    if (typeof obj.unit === 'string' && obj.unit) unit = obj.unit;
  } else if (typeof v === 'string') {
    const m = /^(.*?\d)\s*([A-Za-z%]+)$/.exec(v.trim());
    if (m && !field.unit) {
      valueInput = m[1];
      unit = m[2];
    }
  }
  const value = asDecimal(valueInput, locale);
  if (value === null) return fail(`not a quantity: ${String(valueInput)}`);
  return ok(unit ? { value, unit } : { value });
}

function normaliseCategory(v: unknown, field: Field): NormaliseResult {
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')
    return fail('category must be text');
  const text = String(v).trim();
  const options = field.options;
  if (!options) return ok(text);
  const lower = text.toLowerCase();
  const synonym = Object.entries(options.synonyms).find(([k]) => k.toLowerCase() === lower)?.[1];
  const candidate = synonym ?? text;
  if (options.values.length === 0) return ok(candidate);
  const canonical = options.values.find((val) => val.toLowerCase() === candidate.toLowerCase());
  return canonical ? ok(canonical) : fail(`"${text}" is not one of ${options.values.join(', ')}`);
}

function normaliseBoolean(v: unknown): NormaliseResult {
  if (typeof v === 'boolean') return ok(v);
  if (typeof v === 'number')
    return v === 1 ? ok(true) : v === 0 ? ok(false) : fail(`not a boolean: ${v}`);
  if (typeof v === 'string') {
    const w = v.trim().toLowerCase();
    if (TRUE_WORDS.has(w)) return ok(true);
    if (FALSE_WORDS.has(w)) return ok(false);
  }
  return fail(`not a boolean: ${String(v)}`);
}

function normaliseReference(v: unknown): NormaliseResult {
  if (typeof v === 'string' && UUID.test(v.trim())) return ok(v.trim().toLowerCase());
  if (
    typeof v === 'object' &&
    v !== null &&
    'id' in v &&
    typeof (v as { id: unknown }).id === 'string'
  ) {
    return normaliseReference((v as { id: string }).id);
  }
  // Natural-key text is resolved to an id by the write pipeline (T1.7); keep it tagged until then.
  if (typeof v === 'string' && v.trim() !== '') return ok({ naturalKey: v.trim() });
  return fail('reference must be a record id or a natural key value');
}

function normaliseLocation(v: unknown): NormaliseResult {
  if (typeof v === 'string') return ok({ text: v.trim() });
  if (typeof v === 'object' && v !== null) return ok(v);
  return fail('location must be text or a structured address');
}

/** Normalise one value for one field. Blank input is `null`, which `validateRequired` rejects for required fields. */
export function normaliseValue(
  field: Field,
  input: unknown,
  locale: NormaliseLocale = DEFAULT_LOCALE,
): NormaliseResult {
  if (isBlank(input)) return ok(null);
  switch (field.type) {
    case 'timestamp':
      return normaliseTimestamp(input, locale);
    case 'date':
      return normaliseDate(input, locale);
    case 'money':
      return normaliseMoney(input, field, locale);
    case 'quantity':
      return normaliseQuantity(input, field, locale);
    case 'integer': {
      const d = asDecimal(input, locale);
      if (d === null) return fail(`not a number: ${String(input)}`);
      if (!isInteger(d)) return fail(`not an integer: ${String(input)}`);
      const n = Number(d);
      return Number.isSafeInteger(n) ? ok(n) : fail(`integer out of range: ${d}`);
    }
    case 'decimal': {
      const d = asDecimal(input, locale);
      return d === null ? fail(`not a number: ${String(input)}`) : ok(d);
    }
    case 'text':
      return typeof input === 'object' ? fail('text must be a scalar') : ok(String(input).trim());
    case 'category':
      return normaliseCategory(input, field);
    case 'boolean':
      return normaliseBoolean(input);
    case 'reference':
      return normaliseReference(input);
    case 'location':
      return normaliseLocation(input);
    case 'attachment':
      return typeof input === 'string' && input.trim() !== ''
        ? ok(input.trim())
        : fail('attachment must be an object storage key');
    default: {
      const never: never = field.type;
      return fail(`unknown field type ${String(never)}`);
    }
  }
}

/** Which aggregations a type supports, for the admin console and the semantic validator. */
export const SUPPORTED_AGGREGATIONS: Readonly<Record<SemanticFieldType, readonly string[]>> = {
  timestamp: ['count', 'count_distinct', 'min', 'max'],
  date: ['count', 'count_distinct', 'min', 'max'],
  money: ['sum', 'avg', 'min', 'max', 'count'],
  quantity: ['sum', 'avg', 'min', 'max', 'count'],
  integer: ['sum', 'avg', 'min', 'max', 'count', 'count_distinct'],
  decimal: ['sum', 'avg', 'min', 'max', 'count', 'count_distinct'],
  text: ['count', 'count_distinct'],
  category: ['count', 'count_distinct'],
  boolean: ['count'],
  reference: ['count', 'count_distinct'],
  location: ['count'],
  attachment: ['count'],
};
