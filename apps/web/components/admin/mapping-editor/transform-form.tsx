'use client';

import type { Transform } from '@tessera/schemas';
import { useId } from 'react';
import styles from './mapping-editor.module.css';

export interface TransformFormProps {
  value: Transform;
  /** Source columns of the latest sample, offered where a transform names other columns. */
  sampleColumns: readonly string[];
  onChange: (next: Transform) => void;
}

type ParseNumber = Extract<Transform, { op: 'parse_number' }>;
type Thousands = NonNullable<ParseNumber['thousands']>;

const THOUSANDS_CHOICES: { value: Thousands | 'auto'; label: string }[] = [
  { value: 'auto', label: 'Opposite of decimal' },
  { value: ',', label: 'Comma' },
  { value: '.', label: 'Full stop' },
  { value: ' ', label: 'Space' },
  { value: "'", label: 'Apostrophe' },
  { value: '', label: 'None' },
];

function isThousands(value: string): value is Thousands {
  return THOUSANDS_CHOICES.some((c) => c.value === value && c.value !== 'auto');
}

type DefaultKind = 'text' | 'number' | 'boolean';

function defaultKind(value: string | number | boolean): DefaultKind {
  return typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'text';
}

function defaultValueAs(kind: DefaultKind, text: string): string | number | boolean {
  if (kind === 'number') {
    const n = Number(text);
    return Number.isFinite(n) ? n : 0;
  }
  if (kind === 'boolean') return text === 'true';
  return text;
}

/**
 * The parameters of one transform (R2.17), as a compact form per op. Trim, upper and lower have
 * none and are toggled from the row instead. Every change replaces the whole transform so the
 * document stays the single source of truth for the table and the JSON view.
 */
export function TransformForm({ value, sampleColumns, onChange }: TransformFormProps) {
  const id = useId();
  switch (value.op) {
    case 'trim':
    case 'upper':
    case 'lower':
      return null;
    case 'parse_date':
      return (
        <>
          <label className={styles.field}>
            Format
            <input
              className={styles.input}
              value={value.format}
              placeholder="dd/MM/yyyy"
              onChange={(e) => onChange({ ...value, format: e.target.value })}
            />
          </label>
          <label className={styles.field}>
            Time zone
            <input
              className={styles.input}
              value={value.timezone ?? ''}
              placeholder="Mapping locale"
              onChange={(e) =>
                onChange(
                  e.target.value
                    ? { op: 'parse_date', format: value.format, timezone: e.target.value }
                    : { op: 'parse_date', format: value.format },
                )
              }
            />
          </label>
        </>
      );
    case 'parse_number':
      return (
        <>
          <label className={styles.field}>
            Decimal
            <select
              className={styles.input}
              value={value.decimal}
              onChange={(e) => onChange({ ...value, decimal: e.target.value === ',' ? ',' : '.' })}
            >
              <option value=".">Full stop</option>
              <option value=",">Comma</option>
            </select>
          </label>
          <label className={styles.field}>
            Thousands
            <select
              className={styles.input}
              value={value.thousands ?? 'auto'}
              onChange={(e) => {
                const chosen = e.target.value;
                onChange(
                  isThousands(chosen)
                    ? { op: 'parse_number', decimal: value.decimal, thousands: chosen }
                    : { op: 'parse_number', decimal: value.decimal },
                );
              }}
            >
              {THOUSANDS_CHOICES.map((c) => (
                <option key={c.label} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        </>
      );
    case 'map_value': {
      const pairs = Object.entries(value.map);
      const setPairs = (next: [string, string][]) =>
        onChange({ ...value, map: Object.fromEntries(next) });
      return (
        <>
          <div className={styles.pairs}>
            {pairs.map(([from, to], i) => (
              <div key={i} className={styles.pair}>
                <input
                  className={styles.input}
                  value={from}
                  aria-label={`Value ${i + 1} from`}
                  onChange={(e) =>
                    setPairs(pairs.map((p, n) => (n === i ? [e.target.value, p[1]] : p)))
                  }
                />
                <span aria-hidden="true">→</span>
                <input
                  className={styles.input}
                  value={to}
                  aria-label={`Value ${i + 1} to`}
                  onChange={(e) =>
                    setPairs(pairs.map((p, n) => (n === i ? [p[0], e.target.value] : p)))
                  }
                />
                <button
                  type="button"
                  className={styles.remove}
                  aria-label={`Remove pair ${i + 1}`}
                  onClick={() => setPairs(pairs.filter((_, n) => n !== i))}
                >
                  ×
                </button>
              </div>
            ))}
            <div>
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => setPairs([...pairs, ['', '']])}
                disabled={pairs.some(([from]) => from === '')}
              >
                Add pair
              </button>
            </div>
          </div>
          <label className={styles.field}>
            When no key matches
            <input
              className={styles.input}
              value={value.default ?? ''}
              placeholder="Keep the input"
              onChange={(e) =>
                onChange({
                  op: 'map_value',
                  map: value.map,
                  caseInsensitive: value.caseInsensitive,
                  ...(e.target.value ? { default: e.target.value } : {}),
                })
              }
            />
          </label>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={value.caseInsensitive}
              onChange={(e) => onChange({ ...value, caseInsensitive: e.target.checked })}
            />
            Ignore case
          </label>
        </>
      );
    }
    case 'default': {
      const kind = defaultKind(value.value);
      return (
        <>
          <label className={styles.field}>
            Value
            {kind === 'boolean' ? (
              <select
                className={styles.input}
                value={String(value.value)}
                onChange={(e) => onChange({ ...value, value: e.target.value === 'true' })}
              >
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : (
              <input
                className={styles.input}
                type={kind === 'number' ? 'number' : 'text'}
                value={String(value.value)}
                onChange={(e) =>
                  onChange({ ...value, value: defaultValueAs(kind, e.target.value) })
                }
              />
            )}
          </label>
          <label className={styles.field}>
            As
            <select
              className={styles.input}
              value={kind}
              onChange={(e) => {
                const next = e.target.value as DefaultKind;
                onChange({ ...value, value: defaultValueAs(next, String(value.value)) });
              }}
            >
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="boolean">True or false</option>
            </select>
          </label>
        </>
      );
    }
    case 'concat': {
      const listId = `${id}-columns`;
      return (
        <>
          <label className={styles.field}>
            Then these columns
            <select
              className={styles.input}
              multiple
              size={Math.min(Math.max(sampleColumns.length, 2), 5)}
              value={value.columns}
              aria-describedby={listId}
              onChange={(e) =>
                onChange({
                  ...value,
                  columns: Array.from(e.currentTarget.selectedOptions, (o) => o.value),
                })
              }
            >
              {[...new Set([...sampleColumns, ...value.columns])].map((column) => (
                <option key={column} value={column}>
                  {column}
                </option>
              ))}
            </select>
            <span id={listId} className={styles.sample}>
              {value.columns.length > 0 ? value.columns.join(' + ') : 'Choose at least one'}
            </span>
          </label>
          <label className={styles.field}>
            Separator
            <input
              className={styles.input}
              value={value.separator}
              onChange={(e) => onChange({ ...value, separator: e.target.value })}
            />
          </label>
        </>
      );
    }
    case 'split':
      return (
        <>
          <label className={styles.field}>
            Separator
            <input
              className={styles.input}
              value={value.separator}
              onChange={(e) => onChange({ ...value, separator: e.target.value })}
            />
          </label>
          <label className={styles.field}>
            Part (from 0)
            <input
              className={styles.input}
              type="number"
              min={0}
              step={1}
              value={value.index}
              onChange={(e) =>
                onChange({ ...value, index: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })
              }
            />
          </label>
        </>
      );
  }
}
