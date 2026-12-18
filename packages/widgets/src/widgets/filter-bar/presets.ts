import type { DateRangePreset } from '../../schemas/options';

export interface DateRange {
  /** ISO dates (YYYY-MM-DD), inclusive. */
  from: string;
  to: string;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The date range a preset stands for on a given day, computed in UTC. */
export function presetRange(preset: DateRangePreset, now: Date = new Date()): DateRange {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const to = isoDate(today);
  switch (preset) {
    case 'this_month':
      return {
        from: isoDate(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))),
        to,
      };
    case 'last_30_days': {
      const from = new Date(today);
      from.setUTCDate(from.getUTCDate() - 29);
      return { from: isoDate(from), to };
    }
    case 'year_to_date':
      return { from: isoDate(new Date(Date.UTC(today.getUTCFullYear(), 0, 1))), to };
  }
}

export const PRESET_LABELS: Readonly<Record<DateRangePreset, string>> = {
  this_month: 'This month',
  last_30_days: 'Last 30 days',
  year_to_date: 'Year to date',
};
