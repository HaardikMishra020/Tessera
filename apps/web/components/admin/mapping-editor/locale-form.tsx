'use client';

import type { MappingLocale } from '@/lib/admin/mapping-table';
import styles from './mapping-editor.module.css';

export interface LocaleFormProps {
  value: MappingLocale;
  skipRows: number;
  onChange: (next: { locale: MappingLocale; skipRows: number }) => void;
}

/** The mapping's locale (decimal, date format, time zone, currency) and the rows to skip. */
export function LocaleForm({ value, skipRows, onChange }: LocaleFormProps) {
  const set = (patch: Partial<MappingLocale>) => {
    const next: MappingLocale = { ...value, ...patch };
    for (const key of Object.keys(next) as (keyof MappingLocale)[]) {
      if (next[key] === undefined || next[key] === '') delete next[key];
    }
    onChange({ locale: next, skipRows });
  };
  return (
    <fieldset className={styles.locale} data-testid="mapping-locale">
      <legend>Locale</legend>
      <label>
        Decimal separator
        <select
          className={styles.input}
          value={value.decimal ?? '.'}
          onChange={(e) => set({ decimal: e.target.value === ',' ? ',' : '.' })}
        >
          <option value=".">Full stop (1234.56)</option>
          <option value=",">Comma (1234,56)</option>
        </select>
      </label>
      <label>
        Date format
        <input
          className={styles.input}
          value={value.dateFormat ?? ''}
          placeholder="yyyy-MM-dd"
          onChange={(e) => set({ dateFormat: e.target.value })}
        />
      </label>
      <label>
        Time zone
        <input
          className={styles.input}
          value={value.timezone ?? ''}
          placeholder="UTC"
          onChange={(e) => set({ timezone: e.target.value })}
        />
      </label>
      <label>
        Currency
        <input
          className={styles.input}
          value={value.currency ?? ''}
          placeholder="ISO code, e.g. GBP"
          maxLength={3}
          onChange={(e) => set({ currency: e.target.value.toUpperCase() })}
        />
      </label>
      <label>
        Rows to skip before the header
        <input
          className={styles.input}
          type="number"
          min={0}
          step={1}
          value={skipRows}
          onChange={(e) =>
            onChange({
              locale: value,
              skipRows: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
            })
          }
        />
      </label>
    </fieldset>
  );
}
