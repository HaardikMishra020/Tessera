import { tz } from '@date-fns/tz';
import { isValid, parse as parseDate } from 'date-fns';
import type { Transform } from '@tessera/schemas';
import { parseDecimal } from './decimal';

/** A cell value as it moves through a transform pipeline. */
export type CellValue = string | number | boolean | null;

export interface TransformContext {
  /** All cells of the source row, for `concat`. */
  row: Readonly<Record<string, string>>;
  timezone: string;
}

export class TransformError extends Error {
  constructor(
    readonly op: Transform['op'],
    message: string,
  ) {
    super(message);
    this.name = 'TransformError';
  }
}

const asText = (v: CellValue): string => (v === null ? '' : String(v));

/** Apply one transform step (R1.22). Blank input passes through untouched except for `default`. */
export function applyTransform(
  value: CellValue,
  step: Transform,
  ctx: TransformContext,
): CellValue {
  const blank = value === null || (typeof value === 'string' && value.trim() === '');
  switch (step.op) {
    case 'default':
      return blank ? step.value : value;
    case 'trim':
      return blank ? null : asText(value).trim();
    case 'upper':
      return blank ? null : asText(value).toUpperCase();
    case 'lower':
      return blank ? null : asText(value).toLowerCase();
    case 'parse_date': {
      if (blank) return null;
      const text = asText(value).trim();
      const zone = step.timezone ?? ctx.timezone;
      const parsed = parseDate(text, step.format, new Date(2000, 0, 1), { in: tz(zone) });
      if (!isValid(parsed))
        throw new TransformError('parse_date', `"${text}" does not match ${step.format}`);
      // Date-only formats become calendar dates; formats with a time part become instants.
      return /[Hhmsa]/.test(step.format)
        ? new Date(parsed.getTime()).toISOString()
        : formatCalendarDate(parsed, zone);
    }
    case 'parse_number': {
      if (blank) return null;
      const text = asText(value);
      const parsed = parseDecimal(text, { decimal: step.decimal, thousands: step.thousands });
      if (parsed === null) throw new TransformError('parse_number', `"${text}" is not a number`);
      return parsed;
    }
    case 'map_value': {
      if (blank) return null;
      const text = asText(value).trim();
      const hit = step.caseInsensitive
        ? Object.entries(step.map).find(([k]) => k.trim().toLowerCase() === text.toLowerCase())?.[1]
        : step.map[text];
      if (hit !== undefined) return hit;
      return step.default !== undefined ? step.default : text;
    }
    case 'concat': {
      const parts = [asText(value), ...step.columns.map((c) => ctx.row[c] ?? '')].filter(
        (p) => p !== '',
      );
      return parts.join(step.separator);
    }
    case 'split': {
      if (blank) return null;
      const parts = asText(value).split(step.separator);
      return parts[step.index]?.trim() ?? null;
    }
    default: {
      const never: never = step;
      throw new TransformError((never as Transform).op, 'unknown transform');
    }
  }
}

function formatCalendarDate(d: Date, zone: string): string {
  const local = new Date(d.toLocaleString('en-US', { timeZone: zone }));
  const y = local.getFullYear();
  const m = String(local.getMonth() + 1).padStart(2, '0');
  const day = String(local.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function applyPipeline(
  input: CellValue,
  steps: readonly Transform[],
  ctx: TransformContext,
): CellValue {
  return steps.reduce<CellValue>((v, step) => applyTransform(v, step, ctx), input);
}
